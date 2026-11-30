// Кому доступна /admin и кто считается владельцем бота в Telegram: ADMIN_TELEGRAM_IDS="123,456".
// Владелец бота по умолчанию — @temniy_prinz; переменная среды его дополняет.
const idList = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean).map(Number);

export const OWNER_TELEGRAM_ID = '8181483439';
export const TELEGRAM_ADMIN_IDS = idList(process.env.ADMIN_TELEGRAM_IDS || OWNER_TELEGRAM_ID);
export const isTelegramAdmin = (id) => TELEGRAM_ADMIN_IDS.includes(Number(id));
