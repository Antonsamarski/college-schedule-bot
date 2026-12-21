import test from 'node:test';
import assert from 'node:assert/strict';
import { canShowTeacherContact, findVerifiedTeacherContact, renderTeacherContact } from '../lib/teacherContacts.js';

test('only a verified full name matches; initials and namesakes do not', () => {
  const c = findVerifiedTeacherContact('доцент Гужин Игорь Николаевич');
  assert.match(c.departmentPhone, /300/);
  assert.match(c.source, /^https:\/\/(?:www\.)?ssaa\.ru\//);
  assert.equal(findVerifiedTeacherContact('Гужин И.Н.'), null);
  assert.equal(findVerifiedTeacherContact('Гужин Илья Николаевич'), null);
  assert.match(findVerifiedTeacherContact('Жичкина Людмила Николаевна').departmentPhone, /146/);
});
test('contact audience is restricted to private beta Telegram chats', () => {
  const base = { platform:'telegram',chatType:'private' };
  assert.equal(canShowTeacherContact({ ...base, isTester:true }), true);
  assert.equal(canShowTeacherContact({ ...base, isAdmin:true }), true);
  assert.equal(canShowTeacherContact(base), false);
  assert.equal(canShowTeacherContact({ ...base, chatType:'group', isAdmin:true }), false);
  assert.equal(canShowTeacherContact({ ...base, platform:'max', isTester:true }), false);
});
test('label distinguishes department contact and never substitutes an email', () => {
  const text = renderTeacherContact(findVerifiedTeacherContact('Жильцов Сергей Николаевич'));
  assert.match(text, /Телефон кафедры/);
  assert.doesNotMatch(text, /Рабочая почта|Рабочий телефон/);
  assert.match(renderTeacherContact({department:'<тест>',workEmail:'a@ssaa.ru',workPhone:'123'}), /&lt;тест&gt;[\s\S]+Рабочая почта: a@ssaa\.ru/);
});

test('teacher search only renders the verified block for beta tester', async (t) => {
  const { getPool } = await import('../lib/db.js');
  const { clearFlagCache } = await import('../lib/features.js');
  const { createBot } = await import('../lib/bot.js');
  const previous = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = '1:fixture';
  clearFlagCache();
  t.after(() => {
    if (previous === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = previous;
    clearFlagCache();
  });
  const calls = [];
  t.mock.method(getPool(), 'query', async (s, args) => {
    if (s.startsWith('SELECT * FROM users')) return {rows:[{
      id:args[1], telegram_id:args[1], group_id:7, timezone:'Europe/Samara',
      username:null, state:{consent:true,consentVersion:3},
    }]};
    if (s.includes('FROM beta_testers')) return {rows:args[1] === 5231 ? [{}] : []};
    if (s.includes('SELECT DISTINCT teacher')) return {rows:[{teacher:'Гужин Игорь Николаевич'}]};
    return {rows:[]};
  });
  const bot = createBot();
  bot.botInfo = {id:1,is_bot:true,first_name:'Test',username:'test_bot'};
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === 'sendMessage') calls.push(payload);
    return {ok:true,result:{message_id:7}};
  });
  const run = (id) => bot.handleUpdate({update_id:id,message:{
    message_id:1, date:1, text:'/teacher Гужин',
    entities:[{type:'bot_command',offset:0,length:8}],
    chat:{id,type:'private',first_name:'Test'},
    from:{id,is_bot:false,first_name:'Test'},
  }});
  await run(5231);
  await run(5232);
  assert.equal(calls.length, 2);
  assert.match(calls[0].text, /Телефон кафедры/);
  assert.doesNotMatch(calls[1].text, /Телефон кафедры/);
  assert.ok(calls[0].reply_markup.inline_keyboard.flat().some((button) => button.url?.startsWith('https://ssaa.ru/')));
  assert.ok(!calls[1].reply_markup.inline_keyboard.flat().some((button) => button.url?.startsWith('https://ssaa.ru/')));
});
