import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { createBot } from '../lib/bot.js';
import { getPool } from '../lib/db.js';
import { clearFlagCache } from '../lib/features.js';
import { scheduleDayData, scheduleWeekData, subscribeScheduleWidgets } from '../lib/scheduleWidget.js';
import { SCHEDULE_WIDGET_HTML } from '../lib/scheduleWidgetHtml.js';

const clock = { isToday: true, nowMin: 8 * 60 + 30, sentAt: 1_764_500_000_000 };

test('widget HTML fits Telegram limits and a day fits into chat_data', () => {
  const long = '"\\🧪'.repeat(200);
  const lesson = { subject: long, teacher: long, room: long, time_start: '08:00', time_end: '09:30', subgroup: 1 };
  const lessons = Array.from({ length: 13 }, () => lesson);
  const data = {
    route: 't', title: 'Сегодня · Пн, 23 ноября', group: long, empty: 'Пар нет.',
    lessons, clock, showSubgroup: true,
  };
  assert.ok(Buffer.byteLength(SCHEDULE_WIDGET_HTML) <= 32_768);
  assert.ok(deflateSync(SCHEDULE_WIDGET_HTML, { level: 9 }).length <= 4_096);

  const first = scheduleDayData({ ...data, page: 0 });
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 1024);
  assert.equal(first.pg, 3);
  assert.equal(first.l.length, 6);
  assert.match(first.l[0][2], /…$/);

  const second = scheduleDayData({ ...data, page: 1 });
  assert.equal(second.p, 1);
  assert.equal(second.l.length, 6);
  const last = scheduleDayData({ ...data, page: 9 });
  assert.equal(last.p, 2);
  assert.equal(last.l.length, 1);

  const week = scheduleWeekData({
    route: 'w', title: 'Неделя · 23.11–29.11', group: long, clock,
    days: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((d, i) => [`${d} 2${i}.11`, i]),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(week)) <= 1024);
});

test('webhook subscription preserves the URL and existing update types', async () => {
  const url = 'https://fixture.vercel.app/api/webhook';
  const calls = [];
  const api = {
    getWebhookInfo: async () => ({ url, max_connections: 20, allowed_updates: ['message', 'callback_query'] }),
    setWebhook: async (...args) => calls.push(args),
  };
  await subscribeScheduleWidgets(api, 'fixture');
  assert.deepEqual(calls[0].slice(0, 2), [url, {
    allowed_updates: ['message', 'callback_query', 'widget_query'],
    max_connections: 20, secret_token: 'fixture',
  }]);
  api.getWebhookInfo = async () => ({ url, allowed_updates: [] });
  await subscribeScheduleWidgets(api, 'fixture');
  assert.equal(calls.length, 1);
});

test('widget query receives beta schedule only from the requesting private chat', async (t) => {
  const pool = getPool();
  let betaAllowed = false;
  let consentVersion = 2;
  const sql = [];
  t.mock.method(pool, 'query', async (statement) => {
    sql.push(statement);
    if (statement.includes('FROM feature_flags')) return { rows: [] };
    if (statement.includes('FROM beta_testers')) return { rows: betaAllowed ? [{}] : [] };
    if (statement.includes('FROM users')) return { rows: [{ group_id: 7, timezone: 'Europe/Samara', subgroup: null, state: { consent:true, consentVersion } }] };
    if (statement.includes('FROM groups')) return { rows: [{ id: 7, name: 'Группа 7' }] };
    if (statement.includes('FROM terms')) return { rows: [{ id: 8, date_start: '2026-09-01' }] };
    if (statement.includes('FROM lessons')) return { rows: [{ subject: 'Механика', time_start: '08:00', time_end: '09:30' }] };
    throw new Error('Unexpected query');
  });
  clearFlagCache();
  const token = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = '1:fixture';
  t.after(() => {
    if (token === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = token;
    clearFlagCache();
  });
  const bot = createBot();
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'test_bot' };
  const answers = [];
  bot.api.config.use(async (prev, method, payload) => {
    assert.equal(method, 'answerWidgetQuery');
    answers.push(JSON.parse(payload.data));
    return { ok: true, result: true };
  });
  const event = { id: 'query', from: { id: 42 }, chat: { type: 'private', id: 42 }, message_id: 7 };
  await bot.handleUpdate({ update_id: 1, widget_query: { ...event, data: 'schedule:t:0' } });
  assert.match(answers[0].err, /беты/);
  assert.equal(sql.some((statement) => statement.includes('FROM users')), false);
  betaAllowed = true;
  await bot.handleUpdate({ update_id: 2, widget_query: { ...event, data: 'schedule:w' } });
  assert.match(answers[1].err, /согласие/);
  assert.equal(sql.some((statement) => statement.includes('FROM lessons')), false);
  consentVersion = 3;
  await bot.handleUpdate({ update_id: 3, widget_query: { ...event, data: 'schedule:w' } });
  assert.equal(answers[2].d.length, 7);
  assert.equal(answers[2].r, 'w');
  await bot.handleUpdate({ update_id: 4, widget_query: { ...event, data: 'schedule:d0:0' } });
  assert.equal(answers[3].l[0][2], 'Механика');
  await bot.handleUpdate({ update_id: 5, widget_query: { ...event, chat: { type: 'group', id: -1 }, data: 'schedule:t:0' } });
  assert.match(answers[4].err, /личном чате/);
});

test('HTML switches from today to week, a weekday and the next page', async () => {
  class Element {
    constructor() { this.children = []; this.text = ''; this.hidden = false; this.className = ''; this.handlers = {}; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text; }
    appendChild(element) { this.children.push(element); return element; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    click() { if (this.handlers.click) this.handlers.click(); }
  }
  const ids = 't n w back title sub live list days empty pager page prev next'.split(' ');
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  const empty = {
    v: 2, r: 't', t: 'Сегодня', g: 'Группа', y: 1, n: 510, s: Date.now(),
    l: [], e: 'Пар нет', p: 0, pg: 1,
  };
  const day = {
    ...empty, r: 'd0', t: 'Пн, 23 ноября', p: 0, pg: 2,
    l: [['08:00', '09:30', 'Механика', 'Иванов И.И.', 'ауд. 305', '']],
  };
  const week = {
    v: 2, r: 'w', t: 'Неделя', g: 'Группа', y: 1, n: 510, s: Date.now(),
    d: [['Пн 23.11', 3], ['Вт 24.11', 0]],
  };
  const requests = [];
  const api = {
    chatData: JSON.stringify(empty),
    ready() {},
    async request(action) {
      requests.push(action);
      const data = action === 'schedule:w' ? week : { ...day, p: Number(action.split(':')[2] || 0) };
      return { result: JSON.stringify(data) };
    },
  };
  const document = { getElementById: (id) => elements[id], createElement: () => new Element() };
  runInNewContext(SCHEDULE_WIDGET_HTML.match(/<script>([\s\S]+)<\/script>/)[1], {
    window: { TelegramWidget: api }, document, setInterval: () => 0,
  });
  const settle = () => new Promise(setImmediate);

  elements.w.click();
  await settle();
  assert.equal(elements.title.text, 'Неделя');
  assert.equal(elements.days.hidden, false);
  assert.equal(elements.live.text, 'На неделе 3 пары');
  assert.equal(elements.days.children[0].children[2].text, '3 пары');
  assert.equal(elements.days.children[1].handlers.click !== undefined, true);

  elements.days.children[0].click();
  await settle();
  assert.equal(elements.list.children[0].children[1].children[0].text, 'Механика');
  elements.next.click();
  await settle();
  assert.deepEqual(requests, ['schedule:w', 'schedule:d0', 'schedule:d0:1']);
  assert.equal(elements.page.text, '2 / 2');
});

test('beta panel opens, switches tabs and edits the same Telegram message', async (t) => {
  const pool = getPool();
  const user = { id: 41, telegram_id: 42, username: null, group_id: 7, timezone: 'Europe/Samara', subgroup: null, state: { consent: '2026-12-05', consentVersion: 3 } };
  let tester = true;
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('FROM feature_flags')) return { rows: [] };
    if (sql.includes('FROM beta_testers')) return { rows: tester ? [{}] : [] };
    if (sql.includes('FROM users')) return { rows: [{ ...user, state: { ...user.state } }] };
    if (sql.includes('UPDATE users SET state')) {
      if (sql.includes('jsonb_set')) user.state.screenId = JSON.parse(params[0]);
      else user.state = JSON.parse(params[0]);
      return { rows: [] };
    }
    if (sql.includes('FROM groups')) return { rows: [{ id: 7, name: 'Группа 7' }] };
    if (sql.includes('FROM terms')) return { rows: [{ id: 8, name: 'Семестр', date_start: '2026-09-01' }] };
    if (sql.includes('FROM lessons')) return { rows: [{ subject: 'Механика', time_start: '08:00', weekday: 1 }] };
    throw new Error('Unexpected SQL: ' + sql);
  });
  const oldToken = process.env.BOT_TOKEN;
  const oldNative = process.env.TELEGRAM_NATIVE_WIDGETS;
  process.env.BOT_TOKEN = '1:fixture';
  delete process.env.TELEGRAM_NATIVE_WIDGETS;
  clearFlagCache();
  t.after(() => {
    if (oldToken === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = oldToken;
    if (oldNative === undefined) delete process.env.TELEGRAM_NATIVE_WIDGETS;
    else process.env.TELEGRAM_NATIVE_WIDGETS = oldNative;
    clearFlagCache();
  });
  const bot = createBot();
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'test_bot' };
  const calls = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    if (method === 'getWebhookInfo') return {
      ok: true,
      result: {
        url: 'https://fixture.vercel.app/api/webhook',
        allowed_updates: ['message', 'callback_query', 'widget_query'],
      },
    };
    if (method === 'sendWidget') return {
      ok: false,
      error_code: 400,
      description: 'Bad Request: widget unavailable in fixture',
    };
    return { ok: true, result: method === 'sendMessage' ? { message_id: 51 } : true };
  });
  const from = { id: 8181483439, is_bot: false, first_name: 'Owner' };
  const chat = { id: 8181483439, type: 'private' };
  const message = { message_id: 51, date: 100, chat, text: 'Расписание' };
  await bot.handleUpdate({ update_id: 1, message: {
    ...message, message_id: 49, from, text: '/widget',
    entities: [{ type: 'bot_command', offset: 0, length: 7 }],
  } });
  const first = calls.find((call) => call.method === 'sendMessage');
  assert.match(first.payload.text, /Telegram 400/);
  assert.match(first.payload.text, /Механика/iu);
  assert.equal(first.payload.reply_markup.inline_keyboard[0][0].text, '• Сегодня •');

  async function choose(id, data) {
    await bot.handleUpdate({ update_id: id, callback_query: { id: String(id), from, message, data } });
  }
  await choose(2, 'schedule:panel:tomorrow');
  await choose(3, 'schedule:panel:week');
  const week = calls.at(-1).payload;
  assert.match(week.text, /НЕДЕЛЯ/);
  const sunday = week.reply_markup.inline_keyboard.flat().find((button) => button.text === 'Вс');
  assert.ok(sunday);
  await choose(4, sunday.callback_data);
  const edits = calls.filter((call) => call.method === 'editMessageText');
  assert.equal(edits.length, 3);
  assert.ok(edits.every((call) => call.payload.message_id === 51));
  assert.ok(edits.at(-1).payload.reply_markup.inline_keyboard.flat().some((button) => button.text === '• Вс •'));
  assert.equal(calls.filter((call) => call.method === 'sendMessage').length, 1);
  assert.equal(calls.some((call) => call.method === 'sendWidget'), true);

  from.id = 42;
  chat.id = 42;
  tester = false;
  await choose(5, 'schedule:panel:today');
  assert.match(calls.at(-1).payload.text, /беты/);
  assert.equal(calls.filter((call) => call.method === 'editMessageText').length, 3);
});
