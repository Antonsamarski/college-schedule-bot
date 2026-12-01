/**
 * Список подписчиков для владельца: курсы → группы → люди.
 *
 * Идентификатор человека — telegram_id, а не @username: юзернейм можно сменить
 * или скрыть, и тогда старый список начнёт врать. Поэтому в строке есть и ник
 * (тап копирует), и ссылка на профиль по ID.
 */
import { query } from './db.js';

const NO_GROUP = 'Без группы';
const NO_COURSE = 'Без курса';

function courseNumber(course) {
  const match = /(\d+)/.exec(course || '');
  return match ? Number(match[1]) : 99;
}

/** Строки users + id, название группы и курс из source_params. */
export async function loadUsersForExport() {
  const { rows } = await query(
    `SELECT u.telegram_id, u.username, u.platform, u.subgroup,
            u.created_at, g.id AS group_id, g.name AS group_name,
            g.source_params->>'course' AS course
     FROM users u
     LEFT JOIN groups g ON g.id = u.group_id`
  );
  return rows.sort((a, b) => courseNumber(a.course) - courseNumber(b.course)
    || String(a.course || '').localeCompare(String(b.course || ''), 'ru')
    || String(a.group_name || NO_GROUP).localeCompare(String(b.group_name || NO_GROUP), 'ru')
    || String(a.username || '').localeCompare(String(b.username || ''), 'ru'));
}

/** Курсы → группы → количество людей. */
export function courseGroups(rows) {
  const courses = new Map();
  for (const row of rows) {
    const course = row.course || NO_COURSE;
    if (!courses.has(course)) courses.set(course, { course, users: 0, groups: new Map() });
    const entry = courses.get(course);
    entry.users++;
    const id = row.group_id ?? 0;
    if (!entry.groups.has(id)) entry.groups.set(id, { id, name: row.group_name || NO_GROUP, users: 0 });
    entry.groups.get(id).users++;
  }
  return [...courses.values()]
    .sort((a, b) => courseNumber(a.course) - courseNumber(b.course))
    .map((entry) => ({
      ...entry,
      groups: [...entry.groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    }));
}

/** "Экономика · 2 курс · 3 группа" → "Экономика · 3 группа" (курс уже в заголовке). */
export function groupShort(name) {
  const parts = String(name || '').split(' · ').filter((part) => !/^\d+\s*курс$/i.test(part));
  return parts.join(' · ') || String(name || '');
}

/** Строка списка: ник в <code> копируется тапом, 👤 открывает профиль по ID. */
export const PEOPLE_PAGE_SIZE = 25;

/**
 * Одна страница людей в виде текста + entities.
 *
 * Ссылку tg://user?id=… клиент открывает только если уже знает этот ID,
 * поэтому профиль делаем надёжно: @ник — обычная ссылка t.me, а для людей
 * без ника — text_mention с объектом пользователя (его клиент точно откроет).
 * Заодно @ник остаётся <code>: тап копирует.
 */
export function renderPeoplePage(rows, profiles = new Map()) {
  const state = { text: '', entities: [] };
  const push = (text, entity) => {
    const offset = state.text.length;
    state.text += text;
    if (entity) state.entities.push({ offset, length: text.length, ...entity });
  };
  rows.forEach((row, index) => {
    if (index) push('\n');
    push(row.username ? `@${row.username}` : String(row.telegram_id), { type: 'code' });
    // У MAX-пользователей нет профиля в Telegram — ссылку не рисуем.
    if ((row.platform || 'telegram') === 'max') return;
    if (row.username) {
      push(' ');
      push('👤', { type: 'text_link', url: `https://t.me/${row.username}` });
    } else {
      const user = profiles.get(Number(row.telegram_id));
      if (user) {
        push(' ');
        push('👤', { type: 'text_mention', user });
      }
    }
  });
  return state.text ? state : { text: 'Пока никого.', entities: [] };
}

/** Сборка сообщения из кусков: текст + entities со сквозными смещениями. */
export function textBuilder() {
  const state = { text: '', entities: [] };
  return {
    add(text, entity) {
      if (!text) return this;
      const offset = state.text.length;
      state.text += text;
      if (entity) state.entities.push({ offset, length: text.length, ...entity });
      return this;
    },
    block(block) {
      if (!block?.text) return this;
      const offset = state.text.length;
      state.text += block.text;
      for (const entity of block.entities || []) {
        state.entities.push({ ...entity, offset: entity.offset + offset });
      }
      return this;
    },
    done() { return state; },
  };
}
