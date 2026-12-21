import { escapeHtml } from './format.js';

// Only contacts explicitly published through SSAA's official department directory.
// Department contacts are deliberately not labeled as personal contacts.
const technicalService = Object.freeze({
  department: 'Технический сервис',
  departmentPhone: '+7 (939) 754-04-86, доб. 300',
  source: 'https://ssaa.ru/index.php?catid=90&id=443&option=com_content&view=article',
});
const verified = [
  { name: 'Жильцов Сергей Николаевич', ...technicalService },
  { name: 'Гужин Игорь Николаевич', ...technicalService },
  {
    name: 'Жичкина Людмила Николаевна',
    department: 'Агрохимия, почвоведение и агроэкология',
    departmentPhone: '+7 (939) 754-04-86, доб. 146',
    source: 'https://www.ssaa.ru/raspisanie-ochnoe/90-podrazdeleniya/fakultety/kafedry',
  },
];

const fullNameKey = (name) => String(name || '').normalize('NFC')
  .trim().toLowerCase().replace(/ё/g, 'е')
  .replace(/^(?:(?:ст\.\s*преподаватель|старший преподаватель|доцент|профессор|ассистент|преподаватель)\s+)+/u, '')
  .replace(/\s+/gu, ' ');

export function findVerifiedTeacherContact(name) {
  const key = fullNameKey(name);
  if (!/^[а-я-]+ [а-я-]+ [а-я-]+$/u.test(key)) return null;
  const matches = verified.filter((entry) => fullNameKey(entry.name) === key);
  return matches.length === 1 ? matches[0] : null;
}

export function canShowTeacherContact({ platform, chatType, isAdmin, isTester }) {
  return platform === 'telegram' && chatType === 'private' && Boolean(isAdmin || isTester);
}

export function renderTeacherContact(contact) {
  return [
    '☎️ <b>Служебные контакты</b>',
    contact.department && `Кафедра: ${escapeHtml(contact.department)}`,
    contact.departmentPhone && `Телефон кафедры: ${escapeHtml(contact.departmentPhone)}`,
    contact.workPhone && `Рабочий телефон: ${escapeHtml(contact.workPhone)}`,
    contact.workEmail && `Рабочая почта: ${escapeHtml(contact.workEmail)}`,
  ].filter(Boolean).join('\n');
}
