import { query } from './db.js';

// Не найденная в каталоге заочная группа после окончания известной сессии
// может ждать следующего периода месяцами. Не считаем такой перерыв поломкой.
// Уже опубликованный текущий/будущий период и любые другие ошибки не скрываем.
// Используется только в SELECT-ах, не изменяет sync_error и не отключает синхронизацию.
export const WAITING_SESSION_SQL = `(
  g.source_key IS NOT NULL
  AND COALESCE(g.source_params->>'form', split_part(g.source_key, ':', 2)) IN ('3','4','13')
  AND (g.sync_error IS NULL OR g.sync_error = 'Группы больше нет в расписании на сайте')
  AND EXISTS (SELECT 1 FROM terms t WHERE t.group_id = g.id AND t.date_end < (now() AT TIME ZONE 'Europe/Samara')::date)
  AND NOT EXISTS (SELECT 1 FROM terms t WHERE t.group_id = g.id AND t.date_end >= (now() AT TIME ZONE 'Europe/Samara')::date)
)`;

export async function waitingForSession(group) {
  if (!group?.source_key) return false;
  const form = String(group.source_params?.form ?? group.source_key.split(':')[1]);
  if (!['3','4','13'].includes(form)) return false;
  const { rows } = await query(
    `SELECT ${WAITING_SESSION_SQL} AS waiting FROM groups g WHERE g.id = $1`, [group.id]);
  return rows[0]?.waiting === true;
}
