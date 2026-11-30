/**
 * Локальный предпросмотр виджета расписания без Telegram.
 *
 *   npm run widget:preview
 *
 * Собирает статические HTML-файлы в temp и открывает их в браузере: так видно,
 * как виджет выглядит в пузыре шириной 360 px, и можно потыкать кнопки —
 * подставной TelegramWidget отвечает теми же данными, что пришлёт бот.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { exec } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEDULE_WIDGET_HTML } from '../lib/scheduleWidgetHtml.js';

const dir = join(tmpdir(), 'schedule-widget-preview');
const palette = (dark) => dark
  ? '--tg-theme-bg-color:#17212b;--tg-theme-text-color:#f5f5f5;--tg-theme-hint-color:#7d8b99;--tg-theme-secondary-bg-color:#232e3c;--tg-theme-button-color:#5288c1;--tg-theme-button-text-color:#fff;--tg-theme-accent-text-color:#6ab3f3;--tg-theme-section-separator-color:#101921'
  : '--tg-theme-bg-color:#fff;--tg-theme-text-color:#0f0f0f;--tg-theme-hint-color:#707579;--tg-theme-secondary-bg-color:#f1f1f3;--tg-theme-button-color:#3390ec;--tg-theme-button-text-color:#fff;--tg-theme-accent-text-color:#168acd;--tg-theme-section-separator-color:#e6e6e8';

const html = (body, dark = false) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{${palette(dark)}}
/* Приближение стилей клиента Telegram: в приложении их подставляет сам клиент. */
html{color:var(--tg-theme-text-color);font:15px/1.35 system-ui,sans-serif}
body{margin:0;padding:8px 12px;background:var(--tg-theme-bg-color)}
button{appearance:none;border:0;border-radius:8px;padding:8px 14px;min-height:34px;font:500 14px/1.2 system-ui,sans-serif;background:var(--tg-theme-button-color);color:var(--tg-theme-button-text-color)}
</style>
</head><body>${body}</body></html>`;

const lesson = (start, end, subject, teacher, room, extra = '') =>
  [start, end, subject, teacher, room, extra];

const today = {
  v: 2, r: 't', t: 'Сегодня · Пн, 1 декабря', g: 'ЭК-21 · подгр. 1',
  y: 1, n: 11 * 60 + 40, s: Date.now(), e: 'Пар нет.', p: 0, pg: 1,
  l: [
    lesson('08:00', '09:30', 'Математика', 'Иванова А.И.', 'ауд. 305'),
    lesson('09:45', '11:15', 'Физика', 'Петров С.С.', 'ауд. 210'),
    lesson('11:30', '13:00', 'История', 'Смирнова Е.В.', '2 корпус, ауд. 118'),
    lesson('14:00', '15:30', 'Информатика', 'Кузнецов Д.А.', 'ауд. 402'),
    lesson('15:45', '17:15', 'Физическая культура', '', 'спортзал'),
  ],
};

const tomorrow = {
  ...today, r: 'n', y: 0, t: 'Завтра · Вт, 2 декабря', l: [
    lesson('08:00', '09:30', 'Иностранный язык', 'Орлова М.П.', 'ауд. 117', '2 п/г'),
    lesson('09:45', '11:15', 'Философия', 'Белов А.Н.', 'ауд. 301'),
  ],
};

const week = {
  v: 2, r: 'w', t: 'Неделя · 1.12–7.12', g: 'ЭК-21 · подгр. 1',
  y: 1, n: 11 * 60 + 40, s: Date.now(),
  d: [['Пн 1.12', 5], ['Вт 2.12', 2], ['Ср 3.12', 4], ['Чт 4.12', 6], ['Пт 5.12', 3], ['Сб 6.12', 0], ['Вс 7.12', 0]],
};

const longDay = {
  ...today, r: 'd3', y: 0, p: 0, pg: 2, t: 'Чт, 4 декабря',
  l: Array.from({ length: 6 }, (_, i) => lesson(
    ['08:00', '09:45', '11:30', '14:00', '15:45', '17:30'][i],
    ['09:30', '11:15', '13:00', '15:30', '17:15', '19:00'][i],
    ['Теоретическая механика', 'Сопротивление материалов', 'Электротехника', 'Инженерная графика', 'Метрология', 'Экономика'][i],
    'Преподаватель А.А.', 'ауд. 3' + (10 + i),
  )),
};
const longDaySecond = { ...longDay, p: 1, pg: 2, l: longDay.l.slice(-1).map((row) => [row[0], row[1], 'Практика по экономике', 'Преподаватель А.А.', 'ауд. 320']) };

const empty = {
  v: 2, r: 'd5', t: 'Сб, 6 декабря', g: 'ЭК-21', y: 0, n: 9 * 60, s: Date.now(),
  e: 'Пар нет.', p: 0, pg: 1, l: [],
};

const states = {
  t: today,
  n: tomorrow,
  w: week,
  d3: longDay,
  'd3:1': longDaySecond,
  d5: empty,
};

function stub(key) {
  return `<script>
window.__states=${JSON.stringify(states)};
window.TelegramWidget={
  chatData: JSON.stringify(window.__states[${JSON.stringify(key)}]),
  request: function (data) {
    var state = window.__states[data.replace('schedule:', '')];
    return state ? Promise.resolve({ result: JSON.stringify(state) }) : Promise.reject({ code: 'BAD' });
  },
  ready: function () {}, onEvent: function () {}
};
</script>`;
}

const variants = [
  ['today', 'Сегодня · идёт пара', 't', false],
  ['tomorrow', 'Завтра', 'n', false],
  ['week', 'Неделя', 'w', false],
  ['long', 'День на 6 пар', 'd3', false],
  ['empty', 'Выходной', 'd5', false],
  ['today-dark', 'Сегодня · тёмная тема', 't', true],
];

await mkdir(dir, { recursive: true });
const files = [];
for (const [name, label, hash, dark] of variants) {
  const file = join(dir, name + '.html');
  await writeFile(file, html(stub(hash) + SCHEDULE_WIDGET_HTML, dark));
  files.push([label, file]);
}
const index = html(`<style>
body{display:flex;flex-wrap:wrap;gap:24px;padding:24px;background:#e9e9ee;align-items:flex-start}
figure{margin:0}
figcaption{font:600 13px system-ui;color:#333;margin-bottom:8px}
iframe{width:360px;height:620px;border:0;border-radius:14px;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.14)}
</style>${files.map(([label, file]) => `<figure><figcaption>${label}</figcaption><iframe src="${file.split(/[\\\\/]/).pop()}"></iframe></figure>`).join('')}`);
const indexPath = join(dir, 'index.html');
await writeFile(indexPath, index);
console.log('Предпросмотр:', indexPath);
if (process.argv.includes('--no-open')) process.exit(0);
exec(process.platform === 'win32' ? `start "" "${indexPath}"` : `open "${indexPath}"`);
