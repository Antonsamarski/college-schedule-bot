import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {reportScheduleSync} from '../lib/ownerAlerts.js';

test('sync alerts are sent once on state change and once on recovery, not every tick', async t => {
  let errors = [];
  let value = null;
  let messages = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(String(url), /sendMessage$/);
    messages.push(JSON.parse(init.body).text);
    return Response.json({ok:true});
  });
  t.mock.method(pg.Pool.prototype,'query',async (sql,args) => {
    if(sql.startsWith('SELECT id, name, sync_error')) return {rows:errors};
    if(sql.startsWith('SELECT value FROM app_secrets')) return {rows:value===null?[]:[{value}]};
    if(sql.startsWith('INSERT INTO app_secrets')) {
      if(value!==null) return {rows:[]}; value=args[1]; return {rows:[{key:args[0]}]};
    }
    if(sql.startsWith('UPDATE app_secrets')) {
      if(value!==args[2]) return {rows:[]}; value=args[1]; return {rows:[{key:args[0]}]};
    }
    throw Error('Unexpected mocked query '+sql);
  });
  assert.equal(await reportScheduleSync({errors:0}),false);
  assert.equal(messages.length,0);
  errors=[{id:1,name:'Группа <1>',sync_error:'Группы больше нет в расписании на сайте'}];
  assert.equal(await reportScheduleSync({errors:5}),true);
  assert.match(messages[0],/Группа &lt;1&gt;/);
  assert.equal(await reportScheduleSync({errors:0}),false);
  assert.equal(await reportScheduleSync({errors:8}),false);
  assert.equal(await reportScheduleSync(null),false);
  assert.equal(messages.length,1);
  errors.push({id:2,name:'Группа 2',sync_error:'Недоступен сайт'});
  assert.equal(await reportScheduleSync({errors:1}),true);
  assert.equal(messages.length,2);
  assert.equal(await reportScheduleSync({errors:1,error:'timeout'}),true);
  assert.match(messages[2],/список групп/);
  assert.equal(await reportScheduleSync({errors:1,error:'timeout 2'}),false);
  errors=[];
  assert.equal(await reportScheduleSync({errors:0}),false);
  assert.match(messages[3],/восстановлена/);
  assert.equal(await reportScheduleSync({errors:0}),false);
  assert.equal(messages.length,4);
  // New genuine outage after recovery is not suppressed forever.
  assert.equal(await reportScheduleSync({errors:1,error:'timeout'}),true);
  assert.equal(messages.length,5);
});

test('overlapping ticks reserve a single notification atomically', async t => {
  let value = null;
  let sends = 0;
  t.mock.method(globalThis,'fetch',async () => {sends++;return Response.json({ok:true})});
  t.mock.method(pg.Pool.prototype,'query',async (sql,args)=>{
    if(sql.startsWith('SELECT id, name, sync_error'))return {rows:[{id:1,name:'Группа',sync_error:'timeout'}]};
    if(sql.startsWith('SELECT value'))return {rows:value===null?[]:[{value}]};
    if(sql.startsWith('INSERT INTO app_secrets')) {
      if(value!==null)return {rows:[]}; value=args[1]; return {rows:[{key:args[0]}]};
    }
    if(sql.startsWith('UPDATE app_secrets')){
      if(value!==args[2])return {rows:[]};value=args[1];return {rows:[{key:args[0]}]};
    }
    throw Error('Unexpected query');
  });
  const result=await Promise.all([reportScheduleSync({errors:1}),reportScheduleSync({errors:1})]);
  assert.equal(result.filter(Boolean).length,1);
  assert.equal(sends,1);
});
