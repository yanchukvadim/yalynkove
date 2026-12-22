import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createScheduleService } from '../worker/index.js';
const start=Date.parse('2026-12-23T10:00:00Z');
function setup(available=true){
 let now=start,calls=0,release=null;
 const load=async({now:t})=>{calls++;if(release)await release.wait;const d=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv'});
  return {checkedAt:new Date(t).toISOString(),days:[t,t+86400000].map(x=>({date:d.format(x),available}))};};
 return {service:createScheduleService({load,clock:()=>now}),move:ms=>now+=ms,calls:()=>calls,
  hold(){let go;const wait=new Promise(r=>go=r);release={wait};return ()=>{release=null;go();};}};
}
test('recent schedule is reused; older one is served at once and refreshed behind',async()=>{
 const s=setup();const first=await s.service();s.move(30000);assert.equal(await s.service(),first);assert.equal(s.calls(),1);
 s.move(60000);const go=s.hold();assert.equal(await s.service(),first);assert.equal(await s.service(),first);assert.equal(s.calls(),2);
 go();await new Promise(r=>setTimeout(r,5));assert.notEqual(await s.service(),first);
});
test('over ten minutes old, a new day or a failed schedule is never reused',async()=>{
 const s=setup();const first=await s.service();s.move(600001);assert.notEqual(await s.service(),first);
 const m=setup();m.move(12*3600000-1000);const old=await m.service();m.move(2000);assert.notEqual(await m.service(),old);
 const f=setup(false);await f.service();await f.service();assert.equal(f.calls(),2);
});
