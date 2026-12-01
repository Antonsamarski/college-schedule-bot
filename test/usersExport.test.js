import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseGroups, groupShort, renderPeople, userLine } from '../lib/usersExport.js';

const row = (over = {}) => ({
  telegram_id: 42, username: 'student', platform: 'telegram', subgroup: null,
  created_at: '2026-09-01T10:00:00Z', group_id: 7,
  group_name: 'Экономика · 2 курс · 3 группа', course: '2 курс', ...over,
});

test('courses lead to groups with counts, sorted by course number', () => {
  const courses = courseGroups([
    row(),
    row({ username: null }),
    row({ group_id: 3, group_name: 'Агро · 1 курс · 1 группа', course: '1 курс' }),
    row({ group_id: null, group_name: null, course: null }),
    row({ group_id: 9, group_name: 'Экономика · 2 курс · 1 группа', course: '2 курс' }),
    row({ group_id: 11, group_name: 'Право · 10 курс · 1 группа', course: '10 курс' }),
  ]);
  assert.deepEqual(courses.map((c) => [c.course, c.users]), [
    ['1 курс', 1], ['2 курс', 3], ['10 курс', 1], ['Без курса', 1],
  ]);
  assert.deepEqual(courses[1].groups.map((g) => [g.id, g.name, g.users]), [
    [9, 'Экономика · 2 курс · 1 группа', 1],
    [7, 'Экономика · 2 курс · 3 группа', 2],
  ]);
  assert.deepEqual(courses[3].groups.map((g) => [g.id, g.users]), [[0, 1]]);
});

test('group button drops the course already shown in the header', () => {
  assert.equal(groupShort('Экономика · 2 курс · 3 группа'), 'Экономика · 3 группа');
  assert.equal(groupShort('Без группы'), 'Без группы');
});

test('user line: nick copies on tap, profile opens by id', () => {
  assert.equal(userLine(row()), '<code>@student</code> <a href="tg://user?id=42">👤</a>');
  assert.equal(
    userLine(row({ username: null, telegram_id: 777 })),
    '<code>777</code> <a href="tg://user?id=777">👤</a>',
  );
  assert.equal(userLine(row({ username: 'max_user', platform: 'max' })), '<code>@max_user</code>');
  assert.equal(
    userLine(row({ username: 'a<b>&c' })),
    '<code>@a&lt;b&gt;&amp;c</code> <a href="tg://user?id=42">👤</a>',
  );
});

test('people are split into pages of 25', () => {
  const rows = Array.from({ length: 26 }, (_, i) => row({ telegram_id: 100 + i, username: `u${i}` }));
  const pages = renderPeople(rows);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].split('\n').length, 25);
  assert.match(pages[1], /@u25/);
  assert.deepEqual(renderPeople([]), ['Пока никого.']);
});
