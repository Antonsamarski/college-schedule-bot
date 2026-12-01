/**
 * Выгрузка подписчиков бота для владельца: кто в какой группе и на каком курсе.
 *
 * Идентификатор человека — telegram_id, а не @username: юзернейм можно сменить
 * или скрыть, и тогда старый список начнёт врать. Поэтому в CSV есть и то и
 * другое, а username бот обновляет при каждом сообщении (lib/bot.js).
 */
import { query } from './db.js';
import { escapeHtml } from './format.js';

const NO_GROUP = 'Без группы';
const NO_COURSE = 'Без курса';

function courseNumber(course) {
  const match = /(\d+)/.exec(course || '');
  return match ? Number(match[1]) : 99;
}

/** Строки users + название группы и курс из source_params. */
export async function loadUsersForExport() {
  const { rows } = await query(
    `SELECT u.telegram_id, u.username, u.platform, u.subgroup,
            u.morning_time, u.evening_time, u.created_at,
            g.name AS group_name, g.source_params->>'course' AS course
     FROM users u
     LEFT JOIN groups g ON g.id = u.group_id`
  );
  return rows.sort((a, b) => courseNumber(a.course) - courseNumber(b.course)
    || String(a.course || '').localeCompare(String(b.course || ''), 'ru')
    || String(a.group_name || NO_GROUP).localeCompare(String(b.group_name || NO_GROUP), 'ru')
    || String(a.username || '').localeCompare(String(b.username || ''), 'ru'));
}

/** Сводка по курсам для экрана в /admin. */
export function courseSummary(rows) {
  const map = new Map();
  for (const row of rows) {
    const course = row.course || NO_COURSE;
    if (!map.has(course)) map.set(course, { course, users: 0, groups: new Set(), noUsername: 0 });
    const entry = map.get(course);
    entry.users++;
    if (row.group_name) entry.groups.add(row.group_name);
    if (!row.username) entry.noUsername++;
  }
  return [...map.values()]
    .sort((a, b) => courseNumber(a.course) - courseNumber(b.course))
    .map((entry) => ({ ...entry, groups: entry.groups.size }));
}

const HEAD = ['Курс', 'Группа', 'Подгруппа', '@username', 'ID', 'Платформа', 'Рассылка', 'В боте с'];
const cell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

/**
 * CSV с BOM и «;» — так Excel открывает кириллицу двойным щелчком.
 */
export function usersCsv(rows) {
  const lines = [HEAD.map(cell).join(';')];
  for (const row of rows) {
    const mailing = [row.morning_time, row.evening_time].filter(Boolean).join(' / ') || 'выключена';
    lines.push([
      row.course || NO_COURSE,
      row.group_name || NO_GROUP,
      row.subgroup ?? '',
      row.username ? `@${row.username}` : '—',
      row.telegram_id,
      row.platform === 'max' ? 'MAX' : 'Telegram',
      mailing,
      row.created_at ? new Date(row.created_at).toISOString().slice(0, 10) : '',
    ].map(cell).join(';'));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Строка списка для сообщения: ник в <code> копируется тапом, 👤 — ссылка
 * tg://user?id=… открывает профиль, даже если ника нет.
 */
export function userLine(row) {
  const nick = row.username
    ? `<code>@${escapeHtml(row.username)}</code>`
    : `<code>${row.telegram_id}</code>`;
  const profile = row.platform === 'max' ? '' : ` <a href="tg://user?id=${row.telegram_id}">👤</a>`;
  return nick + profile;
}

/**
 * Разбивает список на страницы сообщений: заголовок группы + люди.
 * Заголовок не отрывается от своей первой строки.
 */
export function renderUserPages(rows, perPage = 18) {
  const pages = [];
  let current = [];
  let lastGroup = null;
  const flush = () => {
    if (current.length) pages.push(current.join('\n'));
    current = [];
  };
  for (const row of rows) {
    const group = row.group_name || NO_GROUP;
    if (group !== lastGroup) {
      if (current.length + 2 > perPage) flush();
      current.push(`<i>${escapeHtml(group)}</i>`);
      lastGroup = group;
    }
    if (current.length + 1 > perPage) flush();
    current.push(userLine(row));
  }
  flush();
  return pages.length ? pages : ['Пока никого.'];
}
