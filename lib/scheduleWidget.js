import { GrammyError } from 'grammy';
import { query } from './db.js';
import { hasFeature, featureState } from './features.js';
import { hasCurrentConsent } from './privacy.js';
import { getActiveTerm, getGroup, getLessonsForDay, groupHasSubgroups } from './schedule.js';
import { addDays, isoWeekday, minutesOf, mondayKeyOf, nowInTimezone, weekParityForDate } from './time.js';
import { SCHEDULE_WIDGET_HTML } from './scheduleWidgetHtml.js';

export const SCHEDULE_WIDGET_UPDATE = 'widget_query';
// schedule:t — сегодня, :n — завтра, :w — неделя, :d0…:d6 — день недели, :N — страница.
const REQUEST = /^schedule:(w|t|n|d[0-6])(?::(\d{1,2}))?$/;
const DAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
// Сколько пар на экран: выше 600 px Telegram обрезает виджет без прокрутки,
// а chat_data больше 1024 байт не примет.
const PAGE_SIZE = 6;
const ERROR = 'Расписание временно недоступно.';
// 13.11.2026 Telegram выключил отправку виджетов всем обычным ботам:
// любой sendWidget отвечает INPUT_MEDIA_WIDGET_NOT_ALLOWED. Это не ошибка
// бота и не настройка, которую можно включить, — ждём, когда вернут.
const WIDGET_DISABLED = 'Telegram отключил виджеты для всех ботов с 13 ноября 2026. '
  + 'Это ограничение на их стороне, включить его нельзя. Расписание пока показываю кнопками — '
  + 'виджет заработает сам, когда Telegram вернёт отправку.';

export async function canUseScheduleWidget(userId, isOwner) {
  if (await featureState('schedule_widget') === 'off') return false;
  return hasFeature('schedule_widget', { platform: 'telegram', userId, isOwner });
}

async function loadDay(groupId, date, subgroup) {
  const term = await getActiveTerm(groupId, date);
  if (!term) return { empty: 'На эту дату нет учебного периода.', lessons: [] };
  const lessons = await getLessonsForDay(term.id, isoWeekday(date), weekParityForDate(date, term.date_start), date, subgroup);
  return { empty: 'Пар нет.', lessons };
}

/** Обрезает строку по длине в байтах UTF-8: chat_data ограничен 1024 байтами. */
function compact(value, maxBytes) {
  const plain = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (Buffer.byteLength(JSON.stringify(plain)) - 2 <= maxBytes) return plain;
  let result = '';
  let bytes = 3; // многоточие
  for (const char of plain) {
    bytes += Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes > maxBytes) break;
    result += char;
  }
  return result.trimEnd() + '…';
}

function shortDate(date) {
  return date.slice(8, 10) + '.' + date.slice(5, 7);
}

function roomLabel(value) {
  const room = String(value ?? '').trim();
  if (!room) return '';
  return /^\d|^[А-ЯA-Z]\d|^к\d/i.test(room) ? `ауд. ${room}` : room;
}

/** Аудитория для тесной карточки: если место не влезает, оставляем номер. */
function roomText(value, maxBytes) {
  const full = roomLabel(value);
  if (Buffer.byteLength(JSON.stringify(full)) - 2 <= maxBytes) return full;
  const number = /([А-ЯA-Z]?\d+[А-ЯA-Z]?)\s*$/i.exec(full);
  if (number) {
    const short = `ауд. ${number[1]}`;
    if (Buffer.byteLength(JSON.stringify(short)) - 2 <= maxBytes) return short;
  }
  return compact(full, maxBytes);
}

function dayTitle(date, today) {
  const rel = date === today ? 'Сегодня' : date === addDays(today, 1) ? 'Завтра' : '';
  const [, month, day] = date.split('-').map(Number);
  return [rel, `${DAY_LABELS[isoWeekday(date) - 1]}, ${day} ${MONTHS_GEN[month - 1]}`].filter(Boolean).join(' · ');
}

/**
 * Состояние дня для виджета. Числа и короткие ключи — не ради экономии на
 * спичках: chat_data в Telegram не больше 1024 байт, и в них должен влезть
 * день целиком, иначе виджет не откроется. Поэтому сначала пробуем щедрые
 * лимиты и ужимаем текст только если день не влез.
 */
const DAY_LIMITS = [
  { group: 48, subject: 64, teacher: 30, room: 18 },
  { group: 32, subject: 48, teacher: 22, room: 12 },
  { group: 24, subject: 36, teacher: 18, room: 10 },
];

function buildDayState({ route, page = 0, title, group, empty, lessons, clock, showSubgroup }, limits) {
  const pages = Math.max(1, Math.ceil(lessons.length / PAGE_SIZE));
  const current = Math.min(Math.max(0, page), pages - 1);
  return {
    v: 2,
    r: route,
    t: title,
    g: compact(group, limits.group),
    y: clock.isToday ? 1 : 0,
    n: clock.nowMin,
    s: clock.sentAt,
    e: empty,
    p: current,
    pg: pages,
    l: lessons.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((lesson) => [
      lesson.time_start || '',
      lesson.time_end || '',
      compact(lesson.subject, limits.subject),
      compact(lesson.teacher, limits.teacher),
      compact(roomText(lesson.room, limits.room), limits.room),
      showSubgroup && lesson.subgroup ? `${lesson.subgroup} п/г` : '',
    ]),
  };
}

export function scheduleDayData(options) {
  let state = buildDayState(options, DAY_LIMITS[0]);
  for (const limits of DAY_LIMITS.slice(1)) {
    if (Buffer.byteLength(JSON.stringify(state)) <= 1024) break;
    state = buildDayState(options, limits);
  }
  return state;
}

export function scheduleWeekData({ route, title, group, days, clock }) {
  return {
    v: 2,
    r: route,
    t: title,
    g: compact(group, 32),
    y: clock.isToday ? 1 : 0,
    n: clock.nowMin,
    s: clock.sentAt,
    d: days.map(([label, count]) => [label, count]),
  };
}

async function loadScheduleWidget(sub, group, route, page = 0) {
  const now = nowInTimezone(sub.timezone);
  const today = now.dateKey;
  const clock = {
    nowMin: minutesOf(now.hhmm),
    sentAt: Date.now(),
    isToday: true,
  };
  const todayMonday = mondayKeyOf(today);
  const hasSubgroups = await groupHasSubgroups(sub.group_id);
  const subgroup = sub.subgroup && hasSubgroups ? sub.subgroup : null;
  const showSubgroup = !subgroup && hasSubgroups;
  const groupLabel = subgroup ? `${group.name} · подгр. ${subgroup}` : group.name;

  if (route === 'w') {
    const days = await Promise.all(DAY_LABELS.map(async (label, index) => {
      const date = addDays(todayMonday, index);
      const { lessons } = await loadDay(sub.group_id, date, subgroup);
      return [`${label} ${shortDate(date)}`, new Set(lessons.map((lesson) => lesson.time_start)).size];
    }));
    return scheduleWeekData({
      route, days, clock,
      title: `Неделя · ${shortDate(todayMonday)}–${shortDate(addDays(todayMonday, 6))}`,
      group: groupLabel,
    });
  }

  const date = route === 't' ? today : route === 'n' ? addDays(today, 1) : addDays(todayMonday, Number(route[1]));
  const day = await loadDay(sub.group_id, date, subgroup);
  return scheduleDayData({
    route, page, showSubgroup, ...day,
    clock: { ...clock, isToday: date === today },
    title: dayTitle(date, today),
    group: groupLabel,
  });
}

function widgetData(state) {
  const data = JSON.stringify(state);
  return Buffer.byteLength(data) <= 1024 ? data : JSON.stringify({ v: 2, err: ERROR });
}

let subscription;
let checkedUntil = 0;

export async function subscribeScheduleWidgets(api, secret, signal) {
  const webhook = await api.getWebhookInfo(signal);
  const url = new URL(webhook.url);
  if (url.protocol !== 'https:' || url.pathname !== '/api/webhook' || url.username || url.password) {
    throw new Error('Unexpected Telegram webhook URL');
  }
  const allowed = webhook.allowed_updates;
  if (!allowed?.length || allowed.includes(SCHEDULE_WIDGET_UPDATE)) return;
  if (!secret || webhook.has_custom_certificate) throw new Error('Register widget_query with the webhook setup script');
  await api.setWebhook(webhook.url, {
    allowed_updates: [...allowed, SCHEDULE_WIDGET_UPDATE],
    max_connections: webhook.max_connections,
    secret_token: secret,
  }, signal);
}

function ensureSubscription(api) {
  if (Date.now() < checkedUntil) return Promise.resolve();
  if (!subscription) {
    subscription = subscribeScheduleWidgets(api, process.env.WEBHOOK_SECRET, AbortSignal.timeout(4000))
      .then(() => { checkedUntil = Date.now() + 5 * 60_000; })
      .finally(() => { subscription = null; });
  }
  return subscription;
}

export async function sendScheduleWidget(api, chatId, sub, group, keyboard, { caption, route = 't' } = {}) {
  const state = await loadScheduleWidget(sub, group, route);
  try {
    await ensureSubscription(api);
  } catch (error) {
    console.warn('Schedule widget update subscription unavailable:', error.message);
    // Без подписки на widget_query Telegram не примет виджет — показываем
    // владельцу причину, а не молчаливое «открылась панель с кнопками».
    throw new Error(`Подписка на widget_query: ${error.message}`, { cause: error });
  }
  try {
    const payload = {
      chat_id: chatId, html: SCHEDULE_WIDGET_HTML, allow_queries: true,
      chat_data: widgetData(state),
      caption: caption ?? 'Расписание · обновляется само. Обычное расписание — по кнопкам ниже.',
      reply_markup: keyboard || undefined,
    };
    return await api.raw.sendWidget(payload, AbortSignal.timeout(5000));
  } catch (error) {
    if (!(error instanceof GrammyError) || ![400, 403, 404, 405, 501].includes(error.error_code)) throw error;
    const detail = String(error.description || error.message || 'Unknown error').replace(/^Bad Request:\s*/i, '');
    console.warn('Schedule widget rejected by Telegram:', error.error_code, detail);
    if (detail.includes('INPUT_MEDIA_WIDGET_NOT_ALLOWED')) throw new Error(WIDGET_DISABLED, { cause: error });
    throw new Error(`Telegram ${error.error_code}: ${detail}`, { cause: error });
  }
}

export async function handleScheduleWidgetQuery(api, incoming, isAdmin) {
  if (typeof incoming.id !== 'string') return;
  const lookup = typeof incoming.data === 'string' && REQUEST.exec(incoming.data);
  let state = { v: 2, err: 'Открой новый виджет в личном чате с ботом.' };
  if (lookup && incoming.chat?.type === 'private' && incoming.chat.id === incoming.from?.id && incoming.message_id) {
    const userId = incoming.from.id;
    try {
      if (!await canUseScheduleWidget(userId, isAdmin(userId))) {
        state = { v: 2, err: 'Виджет доступен только участникам беты.' };
      } else {
        const { rows: [sub] } = await query(
          'SELECT group_id, timezone, subgroup, state FROM users WHERE platform = $1 AND telegram_id = $2',
          ['telegram', userId],
        );
        const inBeta = await featureState('schedule_widget') === 'beta';
        const needsConsent = inBeta && sub?.group_id && !hasCurrentConsent(sub) &&
          await hasFeature('privacy', { platform: 'telegram', userId, isOwner: isAdmin(userId) });
        if (needsConsent) {
          state = { v: 2, err: 'Сначала подтверди согласие в личном чате с ботом.' };
        } else {
          const group = sub?.group_id ? await getGroup(sub.group_id) : null;
          state = group ? await loadScheduleWidget(sub, group, lookup[1], Number(lookup[2] || 0))
            : { v: 2, err: 'Сначала выбери группу в меню бота.' };
        }
      }
    } catch (error) {
      console.error('Schedule widget lookup failed:', error.name);
      state = { v: 2, err: ERROR };
    }
  }
  await api.raw.answerWidgetQuery({ widget_query_id: incoming.id, data: widgetData(state) });
}
