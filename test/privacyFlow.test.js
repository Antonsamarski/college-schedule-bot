import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../lib/bot.js';
import { getPool } from '../lib/db.js';
import { clearFlagCache } from '../lib/features.js';

const user = (state = {}, over = {}) => ({
  id: 1, platform: 'telegram', telegram_id: 42, username: 'nick',
  group_id: 7, timezone: 'Europe/Samara', subgroup: null, state, ...over,
});

function setup(t, initial = {}, over = {}) {
  const pool = getPool();
  const state = { ...initial };
  let deleted = false;
  t.mock.method(pool, 'query', async (statement, params) => {
    if (statement.includes('DELETE FROM users')) { deleted = true; return { rows: [] }; }
    if (statement.includes('DELETE FROM beta_testers')) return { rows: [] };
    if (statement.includes('UPDATE invites')) return { rows: [] };
    if (statement.includes('FROM users')) return { rows: [user({ ...state }, over)] };
    if (statement.includes('FROM groups')) return { rows: [{ id: 7, name: 'Группа 7' }] };
    if (statement.includes('AS has')) return { rows: [{ has: false }] };
    if (statement.includes('FROM lessons')) return { rows: [] };
    if (statement.includes('FROM terms')) return { rows: [] };
    if (statement.includes('UPDATE users SET state = jsonb_set')) return { rows: [] };
    if (statement.includes('UPDATE users SET state = $1')) {
      const next = JSON.parse(params[0]);
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, next);
      return { rows: [] };
    }
    if (statement.includes('UPDATE users SET username')) return { rows: [] };
    if (statement.includes('FROM bot_texts')) return { rows: [] };
    if (statement.includes('FROM feature_flags')) return { rows: [] };
    if (statement.includes('FROM beta_testers')) return { rows: [{}] };
    throw new Error('Unexpected SQL: ' + statement);
  });
  const token = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = '1:fixture';
  clearFlagCache();
  t.after(() => {
    if (token === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = token;
    clearFlagCache();
  });
  const bot = createBot();
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'test_bot' };
  const calls = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    if (method === 'getWebhookInfo') return { ok: true, result: { url: 'https://fixture.vercel.app/api/webhook', allowed_updates: [] } };
    if (method === 'sendMessage' || method === 'editMessageText') return { ok: true, result: { message_id: 51 } };
    return { ok: true, result: true };
  });
  const from = { id: 42, is_bot: false, first_name: 'Nick', username: 'nick' };
  const chat = { id: 42, type: 'private' };
  let id = 100;
  const send = (text) => bot.handleUpdate({ update_id: id++, message: {
    message_id: id, date: 100, chat, from, text,
    entities: text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined,
  } });
  const press = (data) => bot.handleUpdate({ update_id: id++, callback_query: {
    id: String(id), from, data,
    message: { message_id: 50, date: 100, chat, text: 'screen' },
  } });
  return { calls, state, send, press, deleted: () => deleted };
}

test('menu asks for consent only after the group is chosen', async (t) => {
  const env = setup(t);
  await env.send('/start');
  const reply = env.calls.filter((call) => call.method === 'sendMessage').at(-1);
  assert.match(reply.payload.text, /соглашаетесь с/);
  assert.match(reply.payload.text, /t\.me\/test_bot\?start=policy/);
  assert.equal(env.state.consent, undefined);
  const buttons = reply.payload.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.deepEqual(buttons, ['consent:yes']);
});

test('without a group there is no consent screen yet', async (t) => {
  const env = setup(t, {}, { group_id: null });
  await env.send('/start');
  const reply = env.calls.filter((call) => call.method === 'sendMessage').at(-1);
  assert.doesNotMatch(reply.payload.text, /соглашаетесь с/);
});

test('the policy deep link opens the text without asking consent first', async (t) => {
  const env = setup(t);
  await env.send('/start policy');
  const reply = env.calls.filter((call) => call.method === 'sendMessage').at(-1);
  assert.match(reply.payload.text, /ПОЛИТИКА ОБРАБОТКИ ДАННЫХ/);
  const back = reply.payload.reply_markup.inline_keyboard.flat().at(-1);
  assert.equal(back.callback_data, 'consent:show');
});

test('consent_reset shows the consent screen again', async (t) => {
  const env = setup(t, { consent: '2026-12-05', consentVersion: 3 });
  await env.send('/consent_reset');
  assert.equal(env.state.consent, undefined);
  const reply = env.calls.filter((call) => call.method === 'sendMessage').at(-1);
  assert.match(reply.payload.text, /соглашаетесь с/);
});

test('without consent any button leads to the consent screen', async (t) => {
  const env = setup(t);
  await env.press('m');
  const last = env.calls.filter((call) => call.method === 'editMessageText' || call.method === 'sendMessage').at(-1);
  assert.match(last.payload.text, /соглашаетесь с/);
  assert.equal(env.state.consent, undefined);

  await env.press('consent:yes');
  assert.ok(env.state.consent);
});

test('delete needs the full command with the own nick', async (t) => {
  const env = setup(t, { consent: '2026-12-05', consentVersion: 3 });
  await env.send('/delete_me');
  assert.match(env.calls.at(-1).payload.text, /\/delete_me @nick/);
  assert.equal(env.deleted(), false);

  await env.send('/delete_me @other');
  assert.match(env.calls.at(-1).payload.text, /Не совпало/);
  assert.equal(env.deleted(), false);

  await env.send('/delete_me @nick');
  assert.equal(env.deleted(), true);
  assert.match(env.calls.at(-1).payload.text, /Данные удалены/);
});
