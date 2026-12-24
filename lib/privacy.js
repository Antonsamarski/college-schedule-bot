/**
 * Удаление данных пользователя: подтверждение вводится вручную.
 *
 * Кнопки недостаточно — человек должен отправить команду и свой ник (или ID,
 * если ника нет). Так данные не удалятся случайным нажатием.
 */
export function deletePhrase(row) {
  const token = row?.username ? `@${row.username}` : String(row?.telegram_id);
  return `/delete_me ${token}`;
}

/** Аргумент после /delete_me должен совпасть с ником или ID этого человека. */
export function isDeleteConfirmation(argument, row) {
  const expected = row?.username ? `@${row.username}` : String(row?.telegram_id);
  return String(argument || '').trim().toLowerCase() === expected.toLowerCase();
}

// Shared by the consent screen and scheduled private digests.
export const CONSENT_VERSION = 3;
export function hasCurrentConsent(row) {
  const state = row?.state || {};
  return Boolean(state.consent) && Number(state.consentVersion || 0) >= CONSENT_VERSION;
}
