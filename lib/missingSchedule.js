import { query } from './db.js';
import { notifyOwner } from './ownerAlerts.js';
import { nowInTimezone } from './time.js';

export const MISSING_SCHEDULE_NOTICE = 'Сайт СамГАУ пока не предоставил расписание для вашей группы на этот период. Если у вас есть готовое расписание, обратитесь в поддержку (/support).';
const escape = s => String(s ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

// Только ручные запросы на сегодня/будущее. Выходной внутри известного периода
// или ожидание уже загруженного следующего периода — не отсутствие расписания.
export async function missingScheduleRequest(sub, from, to=from, today=nowInTimezone(sub.timezone).dateKey) {
  if (!sub.group_id || to < today) return false;
  const { rows: [g] } = await query(
    `SELECT g.id,g.name,
      EXISTS (SELECT 1 FROM terms t WHERE t.group_id=g.id
        AND t.date_start <= $3::date AND t.date_end >= $2::date
        AND EXISTS(SELECT 1 FROM lessons l WHERE l.term_id=t.id)) AS known_period,
      EXISTS (SELECT 1 FROM terms t WHERE t.group_id=g.id
        AND t.date_start <= $3::date AND t.date_end >= $2::date) AS overlapping_period,
      EXISTS (SELECT 1 FROM terms t WHERE t.group_id=g.id AND t.date_start > $3::date
        AND EXISTS(SELECT 1 FROM lessons l WHERE l.term_id=t.id)) AS known_future
      FROM groups g WHERE g.id=$1 AND g.source_key IS NOT NULL`, [sub.group_id,from,to]);
  if (!g || !['known_period', 'overlapping_period', 'known_future'].every(k => typeof g[k] === 'boolean')) return false;
  if (g.known_period || (!g.overlapping_period && g.known_future)) return false;
  // Владелец хочет видеть каждый ручной запрос, без дневного ограничения.
  // Для сообщения достаточно группы и даты, персональные данные не передаём.
  try {
    const period = from===to ? from : from+' — '+to;
    await notifyOwner('📩 <b>Запрос расписания, которого пока нет</b>\nГруппа: '+escape(g.name)+'\nДата: '+escape(period)+'\nПользователю предложено обратиться в поддержку с готовым расписанием.', {timeoutMs:3000});
  } catch (e) {
    // Не мешаем студенту получить объяснение, если логирование/уведомление не удалось.
    console.error('missingScheduleRequest alert failed',e.message);
  }
  return true;
}
