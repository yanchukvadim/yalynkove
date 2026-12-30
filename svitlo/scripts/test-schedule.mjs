import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, {isEmergency,parseNotices, getSchedule, parseMirror, parseSchedule } from '../worker/index.js';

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
 class Clock extends Date{constructor(...a){super(...(a.length?a:[Clock.at]))}static now(){return Clock.at}}
 const ui=new Function('document','setInterval','Date',script+';return {render}')(document,()=>{},Clock);
 ui.setClock=(date,time)=>{Clock.at=Date.parse(date+'T00:00:00+02:00')+time*60000};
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
 for(const unknown of [{date:dates[1],available:false},{...tomorrow,date:'2026-12-13'},day(dates[1],[slot('00:00','24:00',false)])]){
  assert.match(show([today,unknown]),/Час появи світла ще не відомий/);
 }
 // The last known schedule of the right date counts too: both cards must say the same.
 assert.match(show([{...today,stale:true},{...tomorrow,stale:true}]),/завтра о <strong>01:30/);
 ui.setClock(dates[1],30);
 assert.match(show([tomorrow,{date:'2026-12-13',available:false}]),/Світло з’явиться о <strong>01:30<\/strong> · через 1 год/);
 ui.setClock(dates[0],21*60);
 assert.match(show([today,tomorrow]),/Наступне відключення о <strong>22:30<\/strong> · через 1 год 30 хв/);
 const onAllDay=day(dates[0],[slot('00:00','24:00',true)]);
 const laterCut=day(dates[1],[slot('00:00','08:00',true),slot('08:00','24:00',false)]);
 assert.match(show([onAllDay,laterCut]),/Наступне відключення завтра о <strong>08:00<\/strong> · через 11 год/);
 const possible=day(dates[1],[slot('00:00','01:30',false,true),slot('01:30','24:00',true)]);
 ui.setClock(dates[0],23*60);
 // A confirmed outage turning into a possible one is not a return of the light.
 assert.match(show([today,possible]),/завтра о <strong>01:30<\/strong> · через 2 год 30 хв/);
});

test('sensor status counts time without light, time until it returns',async()=>{
 const page=await (await worker.fetch(new Request('https://example.com/'))).text();
 const script=page.match(/<script>([\s\S]*?)<\/script>/)[1].split("function refreshAll(){")[0];
 const hero={};
 const cards={},document={querySelector:s=>s==='#current-status'?hero:s==='#cards'?cards:{}};
 const today=()=>cards.innerHTML.split('</section>')[0].replace(/<small>/g,' · ').replace(/<[^>]*>/g,'|');
 class Clock extends Date{constructor(...a){super(...(a.length?a:[Clock.at]))}static now(){return Clock.at}}
 const show=(at,slots,log,tomorrow,more,top,extra={})=>{
  Clock.at=Date.parse(at);
  const ui=new Function('document','setInterval','fetch','Date',script+';return {render,set:(g,l,x)=>{lastGrid=g;lastGridLog=l;lastAddress=x.address||null;lastNotices=x.notices||null}}')(document,()=>{},async()=>{throw Error()},Clock);
  const last=log.at(-1);ui.set({grid:last.grid,since:last.at,updated:at,unseen_from:log.at(-2)?.grid===null?log.at(-2).at:null},log,extra);
  ui.render({days:[{date:'2026-12-26',available:true,slots,...more},{date:'2026-12-27',available:Boolean(tomorrow),slots:tomorrow}],...top});
  return hero.innerHTML.replace(/<\/p>/g,'\n').replace(/<[^>]*>/g,'');
 };
 const slot=(start,end,on,possible=false)=>({start,end,on,possible});
 const plan=[slot('00:00','13:30',true),slot('13:30','20:00',false),slot('20:00','24:00',true)];
 const log=[{at:'2026-12-25T20:40:00Z',grid:false},{at:'2026-12-25T23:31:00Z',grid:true}];
 const cut=[...log,{at:'2026-12-26T11:33:00Z',grid:false}];
 let text=show('2026-12-26T14:45:00Z',plan,cut);
 assert.match(text,/Світла немаєз 13:33, вже 3 год 12 хв/);
 assert.match(text,/З’явиться о 20:00, через 3 год 15 хв/);
 text=show('2026-12-26T10:56:00Z',plan,log);
 assert.match(text,/Світло єз 01:31, вже 11 год 25 хв\nСвітла не буде з 13:30, через 34 хв/);
 assert.match(today(),/00:00 — 01:31 · світла не було/);assert.match(today(),/13:30 — 20:00 · за графіком світла не буде/);
 assert.match(show('2026-12-25T23:20:00Z',plan,log.slice(0,1)),/з 25 грудня 22:40, вже 2 год 40 хв/);
 show('2026-12-26T14:45:00Z',plan,cut);
 assert.match(today(),/13:33 — 20:00 · зараз світла немає, з’явиться за графіком/);
 // Overdue: the plan says the light is on, so no return time is invented.
 text=show('2026-12-26T18:20:00Z',plan,cut);
 assert.match(text,/За графіком світло вже мало б бути/);assert.doesNotMatch(text,/З’явиться/);
 assert.match(today(),/13:33 — \? · зараз світла немає, хоча за графіком має бути до 00:00/);assert.match(today(),/без світла: від 8 год 18 хв до 11 год 58 хв/);assert.match(today(),/зі світлом: від 12 год 2 хв до 15 год 42 хв/);
 // Across midnight, and a confirmed outage turning into a possible one is not a return.
 const late=[slot('00:00','13:30',true),slot('13:30','24:00',false)];
 assert.match(show('2026-12-26T14:45:00Z',late,cut,[slot('00:00','01:00',false,true),slot('01:00','24:00',true)]),/З’явиться завтра о 01:00, через 8 год 15 хв/);
 assert.match(show('2026-12-26T14:45:00Z',late,cut),/Час появи світла поки не відомий/);
 // The sensor was blind when the light came back: no invented time, the pause is filled from the plan.
 const night=[slot('00:00','08:30',false),slot('08:30','24:00',true)];
 text=show('2026-12-26T07:30:00Z',night,[{at:'2026-12-25T20:00:00Z',grid:false},{at:'2026-12-26T01:03:00Z',grid:null},{at:'2026-12-26T07:21:00Z',grid:true}]);
 assert.match(text,/змінилося між 03:03 і 09:21, датчик тоді не працював/);assert.doesNotMatch(text,/вже/);
 assert.match(today(),/00:00 — 08:30 · світла не було, частину часу — за графіком/);
 // The cut is late: it stays in the list (29.12.2026: at 09:32 the whole 09:30 — 18:30 had vanished).
 const day=[slot('00:00','08:30',false),slot('08:30','09:30',true),slot('09:30','18:30',false),slot('18:30','20:00',true),slot('20:00','24:00',false)];
 const morning=[{at:'2026-12-25T21:54:00Z',grid:false},{at:'2026-12-26T06:55:30Z',grid:true}];
 text=show('2026-12-26T07:32:00Z',day,morning);
 assert.match(text,/За графіком світла немає з 09:30 до 18:30/);
 assert.match(today(),/00:00 — 08:55 · світла не було/);assert.match(today(),/09:32 — 18:30 · за графіком світла немає з 09:30, але зараз воно є/);
 assert.match(today(),/20:00 — 00:00 · за графіком світла не буде/);assert.match(today(),/без світла: від 12 год 55 хв до 21 год 53 хв/);
 // Light inside a cut: the rest of the plan stays as a possibility, whatever is left of it.
 const inside=[...morning,{at:'2026-12-26T07:40:00Z',grid:false},{at:'2026-12-26T09:00:00Z',grid:true}];
 show('2026-12-26T09:10:00Z',day,inside);
 assert.match(today(),/09:40 — 11:00 · світла не було/);assert.match(today(),/11:10 — 18:30 · за графіком світла немає з 09:30, але зараз воно є/);
 show('2026-12-26T15:50:00Z',day,[...inside.slice(0,3),{at:'2026-12-26T15:45:00Z',grid:true}]);
 assert.match(today(),/09:40 — 17:45 · світла не було/);assert.match(today(),/17:50 — 18:30 · за графіком світла немає з 09:30, але зараз воно є/);assert.match(today(),/без світла: від 21 год до 21 год 40 хв/);
 // The sources stopped (29.12.2026 15:53): the last known schedule still gives the time above and the facts below.
 for(const more of [{stale:true},{aged:true}]){
  text=show('2026-12-26T13:53:00Z',day,[...morning,{at:'2026-12-26T07:44:24Z',grid:false}],null,more);
  assert.match(text,/З’явиться о 18:30, через 2 год 37 хв/);assert.match(text,/за останнім відомим графіком ДТЕК/);
  assert.match(cards.innerHTML,/Графіка на завтра поки немає: нові дані/);assert.match(today(),/Останній відомий графік/);assert.match(today(),/00:00 — 08:55 · світла не було/);
  assert.match(today(),/09:44 — 18:30 · зараз світла немає, з’явиться за графіком/);
 }
 // Emergency cuts (30.12.2026): both cards say that the plan is not in force; without the notice neither does.
 const off=[...morning,{at:'2026-12-26T07:44:24Z',grid:false}];
 text=show('2026-12-26T13:53:00Z',day,off,null,{},{emergency:true});
 assert.match(text,/Орієнтовно з’явиться о 18:30/);assert.match(text,/Діють екстрені відключення/);
 assert.match(today(),/Діють екстрені відключення/);assert.match(today(),/09:44 — 18:30 · зараз світла немає, час появи орієнтовний/);
 text=show('2026-12-26T13:53:00Z',day,off);
 assert.doesNotMatch(text+cards.innerHTML,/екстрен|рієнтовн/);assert.match(text,/З’явиться о 18:30/);
 // DTEK's message for the address (31.12.2026 00:20): its time wins over the plan in both cards.
 const address={available:true,outage:true,stale:true,reason:'Екстрені відключення (аварійне)',restorationTime:'19:43 26.12.2026',updatedAt:'15:20 26.12.2026',reportedAt:'2026-12-26T13:20:00Z'};
 const at='2026-12-26T13:53:00Z';
 text=show(at,day,off,null,{},{emergency:true},{address});
 assert.match(text,/Орієнтовно з’явиться до 19:43, через 3 год 50 хв/);assert.match(text,/Причина: Екстрені відключення/);assert.doesNotMatch(text,/18:30/);
 assert.match(today(),/09:44 — 19:43 · зараз світла немає, орієнтовно з’явиться до 19:43/);assert.match(today(),/20:00 — 00:00/);assert.match(today(),/без світла: 22 год 54 хв/);
 assert.match(show(at,day,off,null,{},{},{address:{...address,restorationTime:'03:43 27.12.2026'}}),/завтра до 03:43, через 11 год 50 хв/);assert.match(today(),/09:44 — 00:00 · зараз/);
 // The plan is in force and has a cut at DTEK's time (31.12.2026 00:39): that time is not promised, all four places follow the plan.
 const night2=[slot('00:00','00:30',false),slot('00:30','03:30',true),slot('03:30','13:00',false),slot('13:00','14:00',true),slot('14:00','23:00',false),slot('23:00','24:00',true)];
 const late2={address:{...address,restorationTime:'03:43 26.12.2026',updatedAt:'00:20 26.12.2026',reportedAt:'2026-12-25T22:20:00Z'}},dark=[{at:'2026-12-25T16:20:00Z',grid:false}];
 text=show('2026-12-25T22:39:00Z',night2,dark,null,{},{},late2);
 assert.match(text,/За графіком світло вже мало б бути, з 00:30 до 03:30/);assert.match(text,/наступне о 13:00/);assert.match(text,/ДТЕК о 00:20 писав про екстрене відключення до 03:43/);assert.doesNotMatch(text,/Орієнтовно з’явиться/);
 assert.match(today(),/00:00 — \? · зараз світла немає, хоча за графіком має бути до 03:30/);assert.match(today(),/03:30 — 13:00/);
 assert.match(today(),/без світла: від 19 год 9 хв до 22 год/);assert.match(today(),/зі світлом: від 2 год до 4 год 51 хв/);assert.match(cards.innerHTML,/unsure/);
 // Emergency: the plan is not in force, so DTEK's time holds and the light goes on from it.
 text=show('2026-12-25T22:39:00Z',night2,dark,null,{},{emergency:true},late2);
 assert.match(text,/Орієнтовно з’явиться до 03:43/);assert.match(today(),/00:00 — 03:43/);assert.doesNotMatch(today(),/03:30|unsure/);assert.match(today(),/без світла: 12 год 43 хв/);
 // Not used: written before this outage, already passed, or the light is on.
 for(const more of [{reportedAt:'2026-12-26T07:00:00Z'},{restorationTime:'15:00 26.12.2026'},{outage:false}])assert.match(show(at,day,off,null,{},{},{address:{...address,...more}}),/З’явиться о 18:30/);
 assert.doesNotMatch(show(at,day,morning,null,{},{},{address}),/19:43/);
 // The channel says "back to the schedules": the notice in the copies is older.
 const plan1={kind:'plan',publishedAt:'2026-12-26T13:25:00Z'},cut1={kind:'emergency',publishedAt:'2026-12-26T13:40:00Z'};
 assert.doesNotMatch(show(at,day,off,null,{},{emergency:true},{notices:[plan1]}),/екстрен/);
 assert.match(show(at,day,off,null,{},{emergency:true},{notices:[cut1,plan1]}),/екстрен/);
});
test('channel messages tell a return to the schedules from emergency cuts',()=>{
 const post=(id,at,text)=>'<div data-post="dtek_ua/'+id+'"><div class="tgme_widget_message_text">'+text+'</div><a class="tgme_widget_message_date"><time datetime="'+at+'"></time></a></div>';
 const html=post(1,'2026-12-30T16:10:33+00:00','На Київщині продовжують діяти екстрені відключення.')+post(2,'2026-12-30T22:25:53+00:00','Київська область: ситуацію стабілізовано. Також повертаємось до графіків відключень.');
 assert.deepEqual(parseNotices(html,Date.parse('2026-12-30T22:40:00Z')).map(m=>m.kind),['plan','emergency']);
});
test('the emergency notice comes from the newest readable copy and goes away with it',()=>{
 const at=h=>new Date(now-h*3600000).toISOString();
 const copy=(h,text,ok=true)=>({regionId:'kyiv-region',lastUpdated:at(h),lastUpdateStatus:{ok,at:at(h)},attention:text&&{text}});
 const notice='Екстрені відключення. Плановий графік не діє.';
 assert.equal(isEmergency([copy(.5,notice),copy(3,null)],now),true);
 assert.equal(isEmergency([copy(3,notice),copy(.5,null)],now),false);
 assert.equal(isEmergency([copy(.5,null,false),copy(1,notice)],now),true);
 assert.equal(isEmergency([copy(1,'Ми проводимо технічні роботи, деякі сервіси тимчасово недоступні.')],now),false);
 assert.equal(isEmergency([copy(7,notice)],now),false);
 assert.equal(isEmergency([],now),false);
});
