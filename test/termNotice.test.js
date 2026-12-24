import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildTodayDigest, buildTomorrowDigest, shouldSendTermNotice } from '../lib/digest.js';
import tick from '../api/tick.js';
import { OWNER_TELEGRAM_ID } from '../lib/admins.js';
import { hasCurrentConsent } from '../lib/privacy.js';

const start = '2027-01-11';
const base = { group_id: 1, timezone: 'Europe/Samara', morning_time: '07:00', evening_time: '20:00' };
const local = (dateKey, weekdayIso) => ({ dateKey, weekdayIso });
const opts = (dateKey, weekdayIso) => ({ localNow: local(dateKey, weekdayIso), scheduledTermNotice: true });
const notice = /Занятия начнутся 11 января/;

test('only three days before and alternate Mondays before classes resume', () => {
  for (const date of ['2026-12-14', '2026-12-28', '2027-01-08']) assert.equal(shouldSendTermNotice(date, start), true, date);
  for (const date of ['2026-12-21', '2027-01-04', '2027-01-07', '2027-01-09', start]) assert.equal(shouldSendTermNotice(date, start), false, date);
  assert.equal(shouldSendTermNotice('2027-01-11', '2027-01-14'), true);
});

test('scheduled digest uses the local send date, one slot, and keeps normal class digests', async (t) => {
  t.mock.method(pg.Pool.prototype, 'query', async (sql, params) => {
    if (sql.includes('date_start <= ')) return { rows: params[1] >= start ? [{ id: 1, date_start: start }] : [] };
    if (sql.includes('t.date_start > ')) return { rows: [{ id: 1, start, has_lessons: true }] };
    if (sql.includes('FROM lessons')) return { rows: [{ subject: 'Алгебра', lesson_no: 1, time_start: '08:00', time_end: '09:30' }] };
    return { rows: [] };
  });
  assert.equal(await buildTodayDigest(base, opts('2027-01-07', 4)), null);
  assert.equal(await buildTomorrowDigest(base, opts('2027-01-07', 4)), null);
  assert.match(await buildTodayDigest(base, opts('2027-01-08', 5)), notice);
  assert.equal(await buildTomorrowDigest(base, opts('2027-01-08', 5)), null);
  assert.match(await buildTomorrowDigest({ ...base, morning_time: null }, opts('2027-01-08', 5)), notice);
  assert.match(await buildTomorrowDigest(base, opts('2027-01-10', 7)), /алгебра/iu);
  assert.match(await buildTodayDigest(base, { localNow: local('2027-01-07', 4) }), notice);
});

test('consent uses the recorded date and current version, not a boolean-only value', () => {
  assert.equal(hasCurrentConsent({state:{consent:'2026-12-21',consentVersion:3}}), true);
  assert.equal(hasCurrentConsent({state:{consent:'2026-12-21',consentVersion:2}}), false);
  assert.equal(hasCurrentConsent({state:{consentVersion:3}}), false);
  assert.equal(hasCurrentConsent({}), false);
});

test('cron limits term notices and gates only private Telegram beta accounts', async (t) => {
  const prior = Object.fromEntries(['CRON_SECRET', 'BOT_TOKEN', 'MAX_BOT_TOKEN', 'EMOJI_PACK'].map((k) => [k, process.env[k]]));
  t.after(() => { for (const [k,v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  process.env.CRON_SECRET = 'test-secret';
  process.env.BOT_TOKEN = '123:test';
  delete process.env.MAX_BOT_TOKEN;
  delete process.env.EMOJI_PACK;
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-07T03:04:00Z') });
  const targets = [];
  let ownerConsent = {};
  let staleConsent = {consent:'2026-12-21',consentVersion:2};
  let activeTerm = false;
  const claims = new Set();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/sendMessage')) {
      const body = JSON.parse(init.body);
      targets.push(body.chat_id);
      return Response.json({ ok: true, result: { message_id: targets.length } });
    }
    if (new URL(url).hostname === 'ssaa.ru' || new URL(url).hostname.endsWith('.ssaa.ru')) return new Response('', {status:200});
    throw new Error('Unexpected mocked fetch: ' + String(url).split('/').at(-1));
  });
  t.mock.method(pg.Pool.prototype, 'query', async (sql, params) => {
    if (sql.startsWith('SELECT * FROM users WHERE group_id')) return {rows: [
      { ...base, id: 1, telegram_id: 101, state: { consent:'2026-12-21', consentVersion:3 } },
      { ...base, id: 2, telegram_id: 102 },
      { ...base, id: 4, telegram_id: Number(OWNER_TELEGRAM_ID), state: ownerConsent },
      { ...base, id: 5, telegram_id: 105, state: staleConsent },
    ]};
    if (sql.startsWith('SELECT * FROM group_chats WHERE group_id')) return {rows: [{ ...base, id: 3, chat_id: -103 }]};
    if (sql.startsWith('SELECT platform, user_id, added_at FROM beta_testers')) return {rows: [{platform:'telegram',user_id:101},{platform:'telegram',user_id:105}]};
    if (sql.includes('date_start <= ')) return {rows: activeTerm ? [{id:1,date_start:start}] : []};
    if (sql.includes('t.date_start > ')) return {rows: [{id:1,start,has_lessons:true}]};
    if (sql.includes('FROM lessons')) return {rows:[{subject:'Алгебра',lesson_no:1,time_start:'08:00',time_end:'09:30'}]};
    if (sql.startsWith('INSERT INTO sent_log') || sql.startsWith('INSERT INTO group_chat_sent_log')) {
      const key = params.join(':');
      if (claims.has(key)) return {rows: []};
      claims.add(key); return {rows: [{id:1}]};
    }
    if (sql.startsWith('DELETE FROM sent_log')) claims.delete(params.join(':'));
    if (sql.startsWith('SELECT key, state FROM feature_flags')) return {rows:[{key:'schedule_widget',state:'off'},{key:'privacy',state:'beta'}]};
    return {rows: []};
  });
  const run = async () => {
    let output;
    await tick({headers:{'x-cron-secret':'test-secret'}}, {
      status(n) { assert.equal(n,200); return this; },
      json(body) { output = body; }, send() {},
    });
    assert.deepEqual(output.errors, []);
    return output;
  };
  assert.equal((await run()).sent, 0);
  assert.deepEqual(targets, []);
  targets.length = 0;
  t.mock.timers.setTime(new Date('2027-01-08T03:04:00Z').valueOf());
  assert.equal((await run()).sent, 3);
  const recipients = [-103, 101, 102].sort((a,b) => a-b);
  assert.deepEqual(targets.sort((a,b) => a-b), recipients);
  assert.equal((await run()).sent, 0);
  targets.length = 0;
  t.mock.timers.setTime(new Date('2026-12-28T03:04:00Z').valueOf());
  assert.equal((await run()).sent, 3);
  assert.deepEqual(targets.sort((a,b) => a-b), recipients);
  // Ordinary active-term digests also honor the same beta consent gate.
  targets.length = 0;
  activeTerm = true;
  t.mock.timers.setTime(new Date('2027-01-11T03:04:00Z').valueOf());
  assert.equal((await run()).sent, 3);
  assert.deepEqual(targets.sort((a,b) => a-b), recipients);
  // A renewed consent restores delivery without changing schedule preferences.
  ownerConsent = {consent:'2027-01-11',consentVersion:3};
  staleConsent = {consent:'2027-01-11',consentVersion:3};
  targets.length = 0;
  t.mock.timers.setTime(new Date('2027-01-12T03:04:00Z').valueOf());
  assert.equal((await run()).sent, 5);
  assert.deepEqual(targets.sort((a,b) => a-b), [...recipients,105,Number(OWNER_TELEGRAM_ID)].sort((a,b)=>a-b));
});

