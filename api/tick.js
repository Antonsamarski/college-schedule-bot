import { timingSafeEqual } from 'node:crypto';
import { Api } from 'grammy';
import { query } from '../lib/db.js';
import { buildTodayDigest, buildTomorrowDigest, isTermStartNotice } from '../lib/digest.js';
import { nowInTimezone, minutesOf } from '../lib/time.js';
import { getGroup } from '../lib/schedule.js';
import { featureState, listBetaTesters } from '../lib/features.js';
import { hasCurrentConsent } from '../lib/privacy.js';
import { sendScheduleWidget } from '../lib/scheduleWidget.js';
import { isTelegramAdmin } from '../lib/admins.js';
import { describeError } from '../lib/errors.js';
import { backgroundSync } from '../lib/ssaaSync.js';
import { runBroadcast } from '../lib/broadcast.js';
import { clearLegacyPins } from '../lib/live.js';
import { alertOwner, countAlertDay, maybeSendMorningSummary } from '../lib/ownerAlerts.js';
import { loadEmojiPack, stripCustomEmoji, hasCustomEmoji } from '../lib/icons.js';
import {
  maxEnabled, maxSend, maxDelete, ensureMaxSubscription, maxTokenFingerprint,
} from '../lib/max.js';

const DEFAULT_TZ = process.env.DEFAULT_TIMEZONE || 'Europe/Moscow';
const escapeText = (t) => String(t ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const TELEGRAM_API = `https://api.telegram.org/bot${process.env.BOT_TOKEN}`;

// Рассылка уходит, если сейчас в промежутке [время рассылки, +SEND_WINDOW_MIN).
// Раньше требовалось точное совпадение минуты: стоило cron-job.org пропустить
// один вызов (а он иногда пропускает), и рассылка за день терялась.
const SEND_WINDOW_MIN = 20;
// Функции дано 30 секунд (vercel.json). Рассылке — до 20 с: что не успели,
// уйдёт на следующем тике (окно SEND_WINDOW_MIN это позволяет). Остаток — на
// подгрузку групп с сайта, но так, чтобы уложиться в 27 с.
const TIME_BUDGET_MS = 20_000;
const PRELOAD_BUDGET_MS = 12_000;
const FUNCTION_BUDGET_MS = 27_000;
// Сколько рассылок отправляем одновременно. Telegram пускает до 30 сообщений
// в секунду на бота, MAX — до 30 запросов в секунду: 6 потоков с запасом.
const SEND_CONCURRENCY = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function tg(method, payload) {
  return fetch(`${TELEGRAM_API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    // Зависший запрос съел бы бюджет функции — обрываем через 8 секунд.
    signal: AbortSignal.timeout(8000),
  });
}

async function sendTelegramMessage(chatId, text, replyMarkup) {
  const body = {
    chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: replyMarkup,
  };
  let resp;
  try {
    resp = await tg('sendMessage', body);
  } catch (error) {
    // Один сетевой сбой на 170 сообщений — обычное дело (ECONNRESET,
    // таймаут). Повторяем через паузу, чтобы человек не остался без рассылки.
    console.warn('sendMessage network error, retrying:', describeError(error));
    await sleep(800);
    resp = await tg('sendMessage', body);
  }
  if (resp.ok) {
    const data = await resp.json().catch(() => ({}));
    return { ok: true, messageId: data.result?.message_id };
  }
  // Кастомные эмодзи недоступны (нет Premium у владельца) — шлём с обычными.
  if (resp.status === 400 && hasCustomEmoji(text)) return sendTelegramMessage(chatId, stripCustomEmoji(text), replyMarkup);
  const bodyText = await resp.text();
  console.error('sendMessage failed:', resp.status, bodyText);
  // 403 — бот заблокирован/удалён из чата, 400 — чата нет: повтор не поможет.
  return { ok: false, retry: resp.status === 429 || resp.status >= 500 };
}

/**
 * "Застолбить" рассылку атомарно: вставка в журнал проходит только у одного
 * вызова, даже если два тика пришли одновременно — поэтому дублей не будет.
 */
async function claim(table, idColumn, id, dateKey, kind) {
  const { rows } = await query(
    `INSERT INTO ${table} (${idColumn}, send_date, kind) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING RETURNING id`,
    [id, dateKey, kind]
  );
  return rows.length > 0;
}

async function unclaim(table, idColumn, id, dateKey, kind) {
  await query(`DELETE FROM ${table} WHERE ${idColumn} = $1 AND send_date = $2 AND kind = $3`, [id, dateKey, kind]);
}

export function isDue(sendTime, hhmm) {
  if (!sendTime) return false;
  const diff = minutesOf(hhmm) - minutesOf(sendTime);
  return diff >= 0 && diff < SEND_WINDOW_MIN;
}

/**
 * Один подписчик (личный пользователь или групповой чат). Ошибка на одном не
 * должна ронять рассылку остальным — поэтому ловится здесь и логируется.
 */
/** Рассылка в MAX. Ошибки 4xx (бот заблокирован, чата нет) повтором не лечатся. */
async function sendMaxDigest(to, text) {
  try {
    const { mid } = await maxSend(to, text);
    return { ok: true, messageId: mid };
  } catch (e) {
    console.error('MAX send failed:', e.description || e.message || e);
    return { ok: false, retry: !e.status || e.status === 429 || e.status >= 500 };
  }
}

let telegramApi;
function widgetApi() {
  if (!telegramApi) telegramApi = new Api(process.env.BOT_TOKEN);
  return telegramApi;
}

/** Текст без HTML — для caption: в подписи к виджету разметка не разбирается. */
function plainText(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(blockquote|p|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Кому доступен виджет: 'all', Set(telegram_id) для беты или null — выключен.
// Считаем один раз на тик, чтобы не дёргать базу на каждого подписчика.
let widgetAudience;
async function widgetAudienceFor() {
  if (widgetAudience !== undefined) return widgetAudience;
  const state = await featureState('schedule_widget');
  if (state === 'off') widgetAudience = null;
  else if (state === 'all') widgetAudience = 'all';
  else widgetAudience = new Set((await listBetaTesters())
    .filter((tester) => tester.platform === 'telegram')
    .map((tester) => Number(tester.user_id)));
  return widgetAudience;
}

/**
 * Утренняя/вечерняя рассылка виджетом: расписание живёт внутри сообщения, а в
 * caption лежит обычный текст — его показывают приложения без поддержки
 * виджетов. null — виджет не отправился, тогда уходит обычное сообщение.
 */
async function tryWidgetDigest(sub, chatId, kind, text) {
  if ((sub.platform || 'telegram') !== 'telegram') return null;
  try {
    const audience = await widgetAudienceFor();
    if (!audience) return null;
    if (audience !== 'all' && !audience.has(Number(sub.telegram_id)) && !isTelegramAdmin(sub.telegram_id)) return null;
    const group = await getGroup(sub.group_id);
    if (!group) return null;
    const message = await sendScheduleWidget(widgetApi(), chatId, sub, group, null, {
      route: kind === 'evening' ? 'n' : 't',
      caption: plainText(text).slice(0, 1000) || 'Расписание',
    });
    return message ? { ok: true, messageId: message.message_id } : null;
  } catch (error) {
    console.error('widget digest failed:', error.message);
    return null;
  }
}

/**
 * Чтобы чат не засорялся: новая рассылка заменяет предыдущую — старую
 * удаляем (Telegram разрешает боту удалять свои сообщения в течение 48 часов).
 * Номера сообщений: в Telegram — числа, в MAX — строки, храним как есть.
 */
async function replacePreviousDigest(sub, { table, chatId, platform }, messageId) {
  const prev = sub.state?.lastDigestId;
  if (prev && prev !== messageId) {
    if (platform === 'max') await maxDelete(prev).catch(() => {});
    else await tg('deleteMessage', { chat_id: chatId, message_id: prev }).catch(() => {});
  }
  await query(
    `UPDATE ${table} SET state = jsonb_set(COALESCE(state, '{}'::jsonb), '{lastDigestId}', $1::jsonb) WHERE id = $2`,
    [JSON.stringify(messageId), sub.id]
  );
  sub.state = { ...(sub.state || {}), lastDigestId: messageId };
}

async function processSubscriber(sub, opts) {
  const { chatId, logTable, logIdColumn, platform, maxTo } = opts;
  if (opts.requireCurrentConsent && !hasCurrentConsent(sub)) return { sent: 0, error: null };
  if (!sub.group_id) return { sent: 0, error: null };

  try {
    const localNow = nowInTimezone(sub.timezone);
    const { hhmm, dateKey } = localNow;
    let sent = 0;

    for (const kind of ['evening', 'morning']) {
      const sendTime = kind === 'evening' ? sub.evening_time : sub.morning_time;
      if (!isDue(sendTime, hhmm)) continue;
      if (!(await claim(logTable, logIdColumn, sub.id, dateKey, kind))) continue;

      try {
        const digestOptions = { termNoticeBeta: opts.termNoticeBeta, localNow };
        const text = kind === 'evening' ? await buildTomorrowDigest(sub, digestOptions) : await buildTodayDigest(sub, digestOptions);
        if (!text) {
          await unclaim(logTable, logIdColumn, sub.id, dateKey, kind);
          continue;
        }
        const widget = logTable === 'sent_log' && !(opts.termNoticeBeta && isTermStartNotice(text))
          ? await tryWidgetDigest(sub, chatId, kind, text) : null;
        const result = widget || (platform === 'max' ? await sendMaxDigest(maxTo, text) : await sendTelegramMessage(chatId, text));
        if (result.ok) {
          sent++;
          if (result.messageId) await replacePreviousDigest(sub, opts, result.messageId);
        }
        else if (result.retry) await unclaim(logTable, logIdColumn, sub.id, dateKey, kind);
      } catch (e) {
        await unclaim(logTable, logIdColumn, sub.id, dateKey, kind);
        throw e;
      }
    }
    return { sent, error: null };
  } catch (e) {
    console.error(`processSubscriber failed for ${logIdColumn}=${sub.id} (chat ${chatId}):`, e);
    return { sent: 0, error: describeError(e) };
  }
}

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Тик запускают двое: внешний будильник (cron-job.org) с CRON_SECRET из
 * настроек Vercel и планировщик pg_cron в самой базе Supabase — у него свой
 * ключ, который лежит только в таблице app_secrets (см. миграцию 007).
 */
export async function isAuthorized(req) {
  const auth = req.headers['x-cron-secret'] || req.query?.secret;
  if (typeof auth !== 'string' || !auth) return false;
  if (sameSecret(auth, process.env.CRON_SECRET)) return true;
  try {
    const { rows } = await query(`SELECT value FROM app_secrets WHERE key = 'tick_secret'`);
    return sameSecret(auth, rows[0]?.value);
  } catch {
    return false; // таблицы ещё нет — пускаем только по CRON_SECRET
  }
}

export default async function handler(req, res) {
  if (!(await isAuthorized(req))) {
    res.status(401).send('unauthorized');
    return;
  }

  const startedAt = Date.now();
  widgetAudience = undefined;
  await loadEmojiPack(async (name) => {
    const r = await tg('getStickerSet', { name });
    const data = await r.json();
    if (!data.ok) throw new Error(data.description);
    return data.result;
  });
  const { rows: users } = await query(
    `SELECT * FROM users WHERE group_id IS NOT NULL AND (morning_time IS NOT NULL OR evening_time IS NOT NULL)`
  );
  const { rows: groupChats } = await query(
    `SELECT * FROM group_chats WHERE group_id IS NOT NULL AND (morning_time IS NOT NULL OR evening_time IS NOT NULL)`
  );

  const betaIds = new Set((await listBetaTesters().catch((error) => {
    console.error('Cannot load term notice beta audience:', error.name);
    return [];
  })).filter((t) => t.platform === 'telegram').map((t) => Number(t.user_id)));
  const privacyState = betaIds.size || users.some((u) => (u.platform || 'telegram') === 'telegram' && isTelegramAdmin(u.telegram_id))
    ? await featureState('privacy').catch(() => 'beta')
    : 'off';
  const jobs = [
    ...users.map((u) => {
      const platform = u.platform || 'telegram';
      const isAdmin = platform === 'telegram' && isTelegramAdmin(u.telegram_id);
      const termNoticeBeta = platform === 'telegram' && (isAdmin || betaIds.has(Number(u.telegram_id)));
      return [u, {
        chatId: u.telegram_id, platform, maxTo: { userId: u.telegram_id },
        logTable: 'sent_log', logIdColumn: 'user_id', table: 'users',
        termNoticeBeta,
        requireCurrentConsent: termNoticeBeta && (isAdmin || privacyState !== 'off'),
      }];
    }),
    ...groupChats.map((g) => [g, {
      chatId: g.chat_id, platform: g.platform || 'telegram', maxTo: { chatId: g.chat_id },
      logTable: 'group_chat_sent_log', logIdColumn: 'group_chat_id', table: 'group_chats',
    }]),
  ].filter(([, o]) => o.platform !== 'max' || maxEnabled());

  let sentCount = 0;
  let skipped = 0;
  const errors = [];

  // Несколько потоков разбирают общую очередь. Раньше рассылки шли по одной,
  // и 90+ человек получали вечернее расписание 15 минут.
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const [sub, opts] = jobs[next++];
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        skipped++;
        continue;
      }
      const result = await processSubscriber(sub, opts);
      sentCount += result.sent;
      if (result.error) errors.push({ table: opts.logTable, id: sub.id, error: result.error });
    }
  }
  await Promise.all(Array.from({ length: SEND_CONCURRENCY }, worker));

  // Разовая уборка закрепов старой функции «Живое расписание».
  let pins = null;
  try {
    pins = await clearLegacyPins();
  } catch (e) {
    console.error('clearLegacyPins failed', e);
  }

  // MAX: проверить подписку на вебхук (MAX отписывает бота после 8 часов
  // ошибок; после перевыпуска токена меняется секрет — переподписываемся).
  let max = null;
  if (maxEnabled()) {
    try {
      const fp = maxTokenFingerprint();
      const { rows } = await query(`SELECT value FROM app_secrets WHERE key = 'max_sub_fp'`);
      const force = rows[0]?.value !== fp;
      max = await ensureMaxSubscription({ force });
      if (force && max !== 'skipped') {
        await query(
          `INSERT INTO app_secrets (key, value) VALUES ('max_sub_fp', $1)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [fp]);
      }
    } catch (e) {
      max = `error: ${e.description || e.message || e}`;
      console.error('MAX subscription check failed', e);
    }
  }

  // Адресные рассылки, поставленные в очередь вручную (audience.auto = true): досылаем по частям.
  try {
    const { rows } = await query("SELECT id FROM broadcasts WHERE NOT done AND audience->>'auto' = 'true' ORDER BY id LIMIT 1");
    if (rows[0] && FUNCTION_BUDGET_MS - (Date.now() - startedAt) > 6000) await runBroadcast(rows[0].id, { budgetMs: 5000 });
  } catch (e) {
    console.error('auto broadcast failed', e);
  }

  // Остаток времени — на фоновую подгрузку групп с сайта (для поиска преподавателя).
  let preload = null;
  const leftMs = Math.min(PRELOAD_BUDGET_MS, FUNCTION_BUDGET_MS - (Date.now() - startedAt));
  if (leftMs > 9000) { // одна загрузка с сайта — до 8 с
    try {
      preload = await backgroundSync(leftMs);
    } catch (e) {
      console.error('backgroundSync failed', e);
    }
  }

  // Тихие сообщения владельцу (студентам не уходит ничего). Любой сбой тут
  // не должен ломать ответ тика.
  try {
    const { dateKey, hhmm } = nowInTimezone(DEFAULT_TZ);
    const problems = [];
    if (errors.length) problems.push(['Сбой рассылки', `Не отправлено подписчикам: ${errors.length}. Первая ошибка: ${escapeText(errors[0].error)}`]);
    if (skipped > 5) problems.push(['Рассылка не успела', `Не хватило времени на ${skipped} подписчиков — досылаются следующим тиком. Если повторяется, нужно ускорять.`]);
    if (typeof max === 'string' && max.startsWith('error')) problems.push(['MAX отвалился', escapeText(max)]);
    if (preload && preload.errors > 3) problems.push(['Сайт ssaa.ru барахлит', `Ошибок загрузки расписания за тик: ${preload.errors}`]);
    for (const [kind, text] of problems) {
      if (await alertOwner(kind, text)) await countAlertDay(dateKey);
    }
    await maybeSendMorningSummary({ dateKey, hhmm });
  } catch (e) {
    console.error('owner notifications failed', e);
  }

  res.status(200).json({
    ok: true,
    max,
    pins,
    preload,
    checkedUsers: users.length,
    checkedGroupChats: groupChats.length,
    sent: sentCount,
    deferred: skipped,
    errors,
  });
}
