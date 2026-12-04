/**
 * Человеческое описание ошибки для лога и алерта владельцу.
 *
 * У fetch в Node сообщение всегда "fetch failed", а причина (ECONNRESET,
 * ETIMEDOUT, ENOTFOUND) лежит в error.cause. Без неё алерт вида
 * «Первая ошибка: fetch failed» не подсказывает, что чинить.
 */
export function describeError(error) {
  const cause = error?.cause;
  const code = cause?.code || cause?.errno || '';
  const name = error?.name && !['Error', 'TypeError'].includes(error.name) ? error.name : '';
  const message = error?.message || String(error);
  const detail = cause?.message && cause.message !== message ? cause.message : '';
  return [name, message, code, detail].filter(Boolean).join(' · ');
}
