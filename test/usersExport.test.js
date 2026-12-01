import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseSummary, usersCsv, userLine, renderUserPages } from '../lib/usersExport.js';

const row = (over = {}) => ({
  telegram_id: 42, username: 'student', platform: 'telegram', subgroup: null,
  morning_time: '07:00', evening_time: '20:00', created_at: '2026-09-01T10:00:00Z',
  group_name: 'Экономика · 2 курс · 3 группа', course: '2 курс', ...over,
});

test('CSV opens in Excel: BOM, semicolons, quoted cells', () => {
  const csv = usersCsv([
    row(),
    row({ telegram_id: 43, username: null, subgroup: 1, morning_time: null, evening_time: null }),
    row({ telegram_id: 44, username: 'a;b"c', group_name: null, course: null }),
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^"Курс";"Группа";"Подгруппа";"@username";"ID";"Платформа";"Рассылка";"В боте с"$/);
  assert.match(lines[1], /"2 курс";"Экономика · 2 курс · 3 группа";"";"@student";"42";"Telegram";"07:00 \/ 20:00";"2026-09-01"/);
  assert.match(lines[2], /"2 курс";"Экономика · 2 курс · 3 группа";"1";"—";"43";"Telegram";"выключена"/);
  assert.match(lines[3], /"@a;b""c"/);
  assert.match(lines[3], /"Без курса";"Без группы"/);
});

test('summary counts users per course, groups and users without username', () => {
  const summary = courseSummary([
    row(),
    row({ username: null }),
    row({ course: '1 курс', group_name: 'Агро · 1 курс · 1 группа' }),
    row({ course: null, group_name: null }),
    row({ course: '10 курс' }),
  ]);
  assert.deepEqual(summary.map((s) => [s.course, s.users, s.groups, s.noUsername]), [
    ['1 курс', 1, 1, 0],
    ['2 курс', 2, 1, 1],
    ['10 курс', 1, 1, 0],
    ['Без курса', 1, 0, 0],
  ]);
});

test('user line: nick copies on tap, profile opens by id', () => {
  assert.equal(
    userLine(row()),
    '<code>@student</code> <a href="tg://user?id=42">👤</a>',
  );
  assert.equal(
    userLine(row({ username: null, telegram_id: 777 })),
    '<code>777</code> <a href="tg://user?id=777">👤</a>',
  );
  assert.equal(
    userLine(row({ username: 'max_user', platform: 'max' })),
    '<code>@max_user</code>',
  );
  assert.equal(
    userLine(row({ username: 'a<b>&c' })),
    '<code>@a&lt;b&gt;&amp;c</code> <a href="tg://user?id=42">👤</a>',
  );
});

test('user pages keep the group heading with its first person', () => {
  const rows = [
    row({ username: 'one' }),
    row({ username: 'two' }),
    row({ username: 'three', group_name: 'Агро · 1 курс · 1 группа', course: '1 курс' }),
  ];
  const pages = renderUserPages(rows, 4);
  assert.equal(pages.length, 2);
  assert.match(pages[0], /^<i>Экономика · 2 курс · 3 группа<\/i>\n<code>@one<\/code>/);
  assert.match(pages[0], /@two/);
  assert.match(pages[1], /^<i>Агро · 1 курс · 1 группа<\/i>\n<code>@three<\/code>/);
  assert.deepEqual(renderUserPages([], 10), ['Пока никого.']);
});
