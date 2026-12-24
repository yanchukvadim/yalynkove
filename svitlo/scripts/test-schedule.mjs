import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { getSchedule, parseMirror, parseSchedule } from '../worker/index.js';

const now=Date.parse('2026-11-13T13:00:00Z');
const today='2026-11-13',tomorrow='2026-11-14';
function fixture(){return {
 regionId:'kyiv-region',lastUpdated:new Date(now).toISOString(),
 lastUpdateStatus:{ok:true,at:new Date(now).toISOString()},
 fact:{update:'13.11.2026 14:55',data:{[Date.parse(today+'T00:00:00+02:00')/1000]:{
  'GPV4.2':Object.fromEntries(Array.from({length:24},(_,i)=>[i+1,i===2?'first':i===11?'second':i===23?'no':'yes']))
 }}},
 // This weekly prediction must never become a confirmed daily schedule.
 preset:{data:{'GPV4.2':{6:Object.fromEntries(Array.from({length:24},(_,i)=>[i+1,'yes']))}}}
};}
const html=date=>'<div data-date="'+date+'">Оновлено: <span>13.11.2026 14:55</span><div class="bz-schedule-slot bz-schedule-slot--on"><span class="bz-schedule-slot__time">00:00 – 24:00</span></div>';
const offline=async()=>{throw Error('unavailable')};
const mirrorOnly=async url=>{if(url.includes('raw.githubusercontent.com'))return Response.json(fixture());throw Error('unavailable');};
function memoryCache(){const entries=new Map();return {async put(k,v){entries.set(k.url,v.clone());},async match(k){return entries.get(k.url)?.clone();}};}

test('converts first/second half hours, merges adjacent hours, preserves midnight',()=>{
 const d=parseMirror(fixture(),today,now);
 assert.deepEqual(d.slots.filter(s=>!s.on),[
  {start:'02:00',end:'02:30',on:false},
  {start:'11:30',end:'12:00',on:false},
  {start:'23:00',end:'24:00',on:false}
 ]);
});
test('does not substitute a weekly prediction for tomorrow',()=>{
 assert.equal(parseMirror(fixture(),tomorrow,now).code,'not-published');
});
test('rejects wrong region, stale collectors, failed attempts and future timestamps',()=>{
 for(const mutate of [d=>d.regionId='kyiv',d=>d.lastUpdated=new Date(now-3600001).toISOString(),d=>d.lastUpdateStatus.ok=false,d=>d.lastUpdateStatus.at=new Date(now-3600001).toISOString(),d=>d.lastUpdated=new Date(now+300001).toISOString()]){
  const d=fixture();mutate(d);assert.throws(()=>parseMirror(d,today,now));
 }
});
test('rejects incomplete hours and unknown states',()=>{
 for(const mutate of [h=>delete h[12],h=>h[12]='unknown']){const d=fixture();mutate(Object.values(d.fact.data)[0]['GPV4.2']);assert.throws(()=>parseMirror(d,today,now));}
});
test('keeps possible outages distinct from confirmed outages',()=>{
 const d=fixture();Object.values(d.fact.data)[0]['GPV4.2'][1]='mfirst';
 assert.deepEqual(parseMirror(d,today,now).slots[0],{start:'00:00',end:'00:30',on:false,possible:true});
});
test('primary parser refuses the wrong date and incomplete day',()=>{
 assert.equal(parseSchedule(html(today),tomorrow).available,false);
 assert.throws(()=>parseSchedule(html(today).replace('24:00','23:00'),today));
});
test('a failed primary automatically uses mirror for the correct group and date',async()=>{
 const d=await getSchedule({fetcher:mirrorOnly,now});
 assert.equal(d.days[0].available,true);assert.equal(d.days[0].fallback,true);assert.equal(d.days[0].stale,false);
 assert.equal(d.days[1].available,false);assert.match(d.days[1].reason,/не підтверджений/);
});
test('primary remains preferred when available; tomorrow is independent',async()=>{
 const fetcher=async url=>url.includes('bezsvitla.com.ua')?new Response(html(url.includes('zavtra')?tomorrow:today)):Response.json(fixture());
 const d=await getSchedule({fetcher,now});
 assert.equal(d.days[0].source.name,'Без світла');assert.equal(d.days[1].available,true);
});
test('accepts the larger primary pages observed in production',async()=>{
 const fetcher=async url=>{
  if(!url.includes('bezsvitla.com.ua'))throw Error('unavailable');
  return new Response(html(url.includes('zavtra')?tomorrow:today)+' '.repeat(617000));
 };
 const d=await getSchedule({fetcher,now});
 assert.deepEqual(d.days.map(d=>[d.date,d.available,d.source?.name]),[
  [today,true,'Без світла'],[tomorrow,true,'Без світла']
 ]);
});
test('still rejects a primary page above the new size cap',async()=>{
 const fetcher=async url=>{
  if(!url.includes('bezsvitla.com.ua'))throw Error('unavailable');
  return new Response(html(url.includes('zavtra')?tomorrow:today)+' '.repeat(2000001));
 };
 const d=await getSchedule({fetcher,now});
 assert.ok(d.days.every(d=>!d.available));
});
test('secondary mirror transport works when GitHub transport fails',async()=>{
 const fetcher=async url=>{if(url.includes('cdn.jsdelivr.net'))return Response.json(fixture());throw Error('unavailable');};
 assert.equal((await getSchedule({fetcher,now})).days[0].available,true);
});
test('the freshest of several copies wins, a stalled one does not block it',async()=>{
 const fetcher=async url=>{if(!url.includes('raw.githubusercontent.com'))throw Error('unavailable');const d=fixture();if(!url.includes('AlexSoft132')){d.lastUpdated=d.lastUpdateStatus.at=new Date(now-9*3600000).toISOString();}return Response.json(d);};
 const d=(await getSchedule({fetcher,now})).days[0];
 assert.equal(d.available,true);assert.equal(d.aged,undefined);assert.match(d.source.url,/AlexSoft132/);
});
test('when every copy stalled, the published schedule for this date is shown with a warning, up to 30 hours',async()=>{
 const at=age=>async url=>{if(!url.includes('raw.githubusercontent.com'))throw Error('unavailable');const d=fixture();d.lastUpdated=d.lastUpdateStatus.at=new Date(now-age).toISOString();return Response.json(d);};
 const d=(await getSchedule({fetcher:at(9*3600000),now})).days;
 assert.equal(d[0].available,true);assert.equal(d[0].aged,true);assert.equal(d[1].available,false);
 assert.equal((await getSchedule({fetcher:at(31*3600000),now})).days[0].available,false);
});
test('malformed/HTML mirror responses never become an empty outage schedule',async()=>{
 const d=await getSchedule({fetcher:async()=>new Response('<html>challenge</html>'),now});
 assert.equal(d.days.every(d=>!d.available),true);
});
test('last successful same-day schedule survives a total source failure with stale label',async()=>{
 const cache=memoryCache();await getSchedule({fetcher:mirrorOnly,now,cache});
 const d=await getSchedule({fetcher:offline,now:now+600000,cache});
 assert.equal(d.days[0].available,true);assert.equal(d.days[0].stale,true);
 assert.equal(d.days[0].checkedAt,new Date(now).toISOString());assert.equal(d.days[1].available,false);
});
test('discard saved data after six hours and never carry it across dates',async()=>{
 const cache=memoryCache();await getSchedule({fetcher:mirrorOnly,now,cache});
 assert.equal((await getSchedule({fetcher:offline,now:now+21600001,cache})).days[0].available,false);
 const next=await getSchedule({fetcher:offline,now:Date.parse('2026-11-13T22:05:00Z'),cache});
 assert.equal(next.days[0].date,tomorrow);assert.equal(next.days[0].available,false);
});
test('dates follow Kyiv during DST',async()=>{
 const d=await getSchedule({fetcher:offline,now:Date.parse('2026-07-01T21:15:00Z')});
 assert.deepEqual(d.days.map(d=>d.date),['2026-07-02','2026-07-03']);
});
test('served UI JavaScript parses and operational notices stay collapsed',async()=>{
 const page=await (await worker.fetch(new Request('https://example.com/'))).text();
 const script=page.match(/<script>([\s\S]*?)<\/script>/)[1];
 assert.doesNotThrow(()=>new Function(script));
 assert.match(script,/wasOpen\?' open':''/);
 assert.match(page,/Черга 4\.2/);
});

test('hero follows continuous outages across midnight and keeps uncertain endpoints unknown',async()=>{
 const page=await (await worker.fetch(new Request('https://example.com/'))).text();
 const script=page.match(/<script>([\s\S]*?)<\/script>/)[1].split("function refreshAll(){")[0];
 const nodes=new Map();
 const document={querySelector:s=>{if(!nodes.has(s))nodes.set(s,{});return nodes.get(s)}};
 const ui=new Function('document','setInterval',script+';return {render,nextTransition,setClock:(date,time)=>{currentDates=()=>[date,new Date(Date.parse(date+"T12:00:00Z")+86400000).toISOString().slice(0,10)];currentMinute=()=>time}}')(document,()=>{});
 const dates=['2026-12-11','2026-12-12'];
 const slot=(start,end,on,possible=false)=>({start,end,on,possible});
 const day=(date,slots)=>({date,available:true,slots});
 const today=day(dates[0],[slot('00:00','22:30',true),slot('22:30','24:00',false)]);
 const tomorrow=day(dates[1],[slot('00:00','01:30',false),slot('01:30','24:00',true)]);
 ui.setClock(dates[0],22*60+35);
 const show=days=>{ui.render({days});return nodes.get('#current-status').innerHTML};
 const hero=show([today,tomorrow]);
 assert.match(hero,/Світло з’явиться завтра о <strong>01:30<\/strong> · через 2 год 55 хв/);
 assert.doesNotMatch(hero,/<strong>00:00/);
 const midnightOn=day(dates[1],[slot('00:00','24:00',true)]);
 assert.match(show([today,midnightOn]),/завтра о <strong>00:00<\/strong> · через 1 год 25 хв/);
 for(const unknown of [{date:dates[1],available:false},{...tomorrow,stale:true},{...tomorrow,date:'2026-12-13'},day(dates[1],[slot('00:00','24:00',false)])]){
  assert.match(show([today,unknown]),/Час появи світла ще не відомий/);
 }
 ui.setClock(dates[1],30);
 assert.match(show([tomorrow,{date:'2026-12-13',available:false}]),/Світло з’явиться о <strong>01:30<\/strong> · через 1 год/);
 ui.setClock(dates[0],21*60);
 assert.match(show([today,tomorrow]),/Наступне відключення о <strong>22:30<\/strong> · через 1 год 30 хв/);
 const onAllDay=day(dates[0],[slot('00:00','24:00',true)]);
 const laterCut=day(dates[1],[slot('00:00','08:00',true),slot('08:00','24:00',false)]);
 assert.match(show([onAllDay,laterCut]),/Наступне відключення завтра о <strong>08:00<\/strong> · через 11 год/);
 const possible=day(dates[1],[slot('00:00','01:30',false,true),slot('01:30','24:00',true)]);
 assert.equal(ui.nextTransition([today,possible],today.slots[1],23*60,dates).minute,1440);
});
