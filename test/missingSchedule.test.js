import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { missingScheduleRequest, MISSING_SCHEDULE_NOTICE } from '../lib/missingSchedule.js';
import {buildDateView,buildWeekView,buildTodayDigest} from '../lib/digest.js';
const sub={group_id:1,timezone:'Europe/Samara'};
const today='2027-01-02';

test('unpublished schedules notify owner once per group/day; known periods and known future do not',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2027-01-02T03:00:00Z')});
  let g={id:1,name:'Группа <1>',known_period:false,overlapping_period:false,known_future:false};
  const claims=new Map(), messages=[];
  let lookups=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    messages.push(JSON.parse(init.body).text);return Response.json({ok:true});
  });
  t.mock.method(pg.Pool.prototype,'query',async(sql,args)=>{
    if(sql.startsWith('SELECT g.id,g.name')){lookups++;return {rows:g?[g]:[]}}
    if(sql.startsWith('INSERT INTO app_secrets')){
      if(claims.get(args[0])===args[1])return {rows:[]};
      claims.set(args[0],args[1]);return {rows:[{key:args[0]}]};
    }
    throw new Error('Unexpected mocked query '+sql);
  });
  assert.equal(await missingScheduleRequest(sub,'2026-12-01','2026-12-01',today),false);
  assert.equal(lookups,0);
  assert.equal(await missingScheduleRequest(sub,today,today,today),true);
  assert.equal(await missingScheduleRequest(sub,'2027-01-03','2027-01-03',today),true);
  assert.equal(messages.length,1);
  assert.match(messages[0],/Группа &lt;1&gt;/);
  assert.doesNotMatch(messages[0],/user_id|telegram_id/);
  g={...g,known_future:true};
  assert.equal(await missingScheduleRequest(sub,today,today,today),false);
  g={...g,known_period:true,overlapping_period:true};
  assert.equal(await missingScheduleRequest(sub,today,today,today),false);
  g={...g,known_period:false,overlapping_period:true};
  assert.equal(await missingScheduleRequest(sub,today,today,today),true); // empty announced period
  g=null;
  assert.equal(await missingScheduleRequest(sub,today,today,today),false);
  assert.equal(messages.length,1);
  t.mock.timers.setTime(new Date('2027-01-03T03:00:00Z').valueOf());
  g={id:1,name:'Группа',known_period:false,overlapping_period:false,known_future:false};
  assert.equal(await missingScheduleRequest(sub,'2027-01-03'),true);
  assert.equal(messages.length,2);
});
test('manual day/week show the missing message and do not call it a free day; automatic digest stays quiet',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2027-01-02T03:00:00Z')});
 let sent=0, claimed=false;
 t.mock.method(globalThis,'fetch',async()=>{sent++;return Response.json({ok:true})});
 t.mock.method(pg.Pool.prototype,'query', async(sql,args)=>{
   if(sql.startsWith('SELECT g.id,g.name')) return {rows:[{id:1,name:'Нет расписания',known_period:false,overlapping_period:false,known_future:false}]};
   if(sql.startsWith('INSERT INTO app_secrets')){if(claimed)return {rows:[]};claimed=true;return {rows:[{key:args[0]}]}}
   return {rows:[]};
 });
 const daily=await buildDateView(sub,today);
 assert.ok(daily.includes(MISSING_SCHEDULE_NOTICE));
 assert.doesNotMatch(daily,/Свободный день|ПАР НЕТ/);
 const weekly=await buildWeekView(sub,'2026-12-28');
 assert.ok(weekly.includes(MISSING_SCHEDULE_NOTICE));
 assert.doesNotMatch(weekly,/пар нет/iu);
 assert.equal(await buildTodayDigest(sub,{scheduledTermNotice:true,localNow:{dateKey:today,weekdayIso:6}}),null);
 assert.equal(sent,1);
});
