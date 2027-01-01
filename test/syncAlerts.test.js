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
    if(sql.startsWith('SELECT g.id, g.name, g.sync_error')) return {rows:errors};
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
  const waiting={id:99,name:'Заочная, ожидает сессию',sync_error:'Группы больше нет в расписании на сайте',waiting:true};
  errors=[waiting];
  assert.equal(await reportScheduleSync({errors:1}),false);
  assert.equal(messages.length,0);
  errors=[waiting,{id:1,name:'Группа <1>',sync_error:'Группы больше нет в расписании на сайте'}];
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
  errors=[waiting];
  assert.equal(await reportScheduleSync({errors:1}),false);
  assert.match(messages[3],/в норме/);
  assert.equal(await reportScheduleSync({errors:0}),false);
  assert.equal(messages.length,4);
  // New genuine outage after recovery is not suppressed forever.
  assert.equal(await reportScheduleSync({errors:1,error:'timeout'}),true);
  assert.equal(messages.length,5);
  // A distinct failed import is still an alert, even when the only stored error is an expected session gap.
  assert.equal(await reportScheduleSync({errors:2,importErrors:1}),true);
  assert.match(messages[5],/фоновой загрузке/);
});

test('overlapping ticks reserve a single notification atomically', async t => {
  let value = null;
  let sends = 0;
  t.mock.method(globalThis,'fetch',async () => {sends++;return Response.json({ok:true})});
  t.mock.method(pg.Pool.prototype,'query',async (sql,args)=>{
    if(sql.startsWith('SELECT g.id, g.name, g.sync_error'))return {rows:[{id:1,name:'Группа',sync_error:'timeout'}]};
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

test('settings distinguish an expected session gap from an actual failure', async t => {
  const {waitingForSession}=await import('../lib/syncStatus.js');
  let calls=0;
  let waiting=true;
  t.mock.method(pg.Pool.prototype,'query',async (sql,args)=>{
    assert.match(sql,/NOT EXISTS \(SELECT 1 FROM terms/);
    assert.deepEqual(args,[1]);
    calls++;
    return {rows:[{waiting}]};
  });
  assert.equal(await waitingForSession({id:1,source_key:'ssaa:11:Колледж:1:1',source_params:{form:11}}),false);
  assert.equal(calls,0);
  assert.equal(await waitingForSession({id:1,source_key:'ssaa:13:Колледж:1:1',source_params:{form:13}}),true);
  waiting=false;
  assert.equal(await waitingForSession({id:1,source_key:'ssaa:13:Колледж:1:1',source_params:{form:13}}),false);
  assert.equal(calls,2);
});
