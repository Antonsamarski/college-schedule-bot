import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseGroups, groupShort, renderPeoplePage, textBuilder } from '../lib/usersExport.js';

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
  const profiles = new Map([[2, { id: 2, is_bot: false, first_name: 'Иван' }]]);
  const page = renderPeoplePage([
    row({ telegram_id: 1, username: 'one' }),
    row({ telegram_id: 2, username: null }),
    row({ telegram_id: 3, username: null }),
    row({ telegram_id: 4, username: 'maxnick', platform: 'max' }),
  ], profiles);

  assert.equal(page.text, '@one 👤\n2 👤\n3\n@maxnick');
  assert.deepEqual(page.entities, [
    { offset: 0, length: 4, type: 'code' },
    { offset: 5, length: 2, type: 'text_link', url: 'https://t.me/one' },
    { offset: 8, length: 1, type: 'code' },
    { offset: 10, length: 2, type: 'text_mention', user: { id: 2, is_bot: false, first_name: 'Иван' } },
    { offset: 13, length: 1, type: 'code' },
    { offset: 15, length: 8, type: 'code' },
  ]);
  assert.deepEqual(renderPeoplePage([]), { text: 'Пока никого.', entities: [] });
});

test('builder shifts block entities and keeps bold headings', () => {
  const page = renderPeoplePage([row({ telegram_id: 1, username: 'one' })]);
  const built = textBuilder()
    .add('👥 ')
    .add('Группа', { type: 'bold' })
    .add('\n')
    .block(page)
    .done();
  assert.equal(built.text, '👥 Группа\n@one 👤');
  assert.deepEqual(built.entities[0], { offset: 3, length: 6, type: 'bold' });
  assert.equal(built.entities[1].offset, 10);
  assert.equal(built.entities[2].offset, 15);
});
