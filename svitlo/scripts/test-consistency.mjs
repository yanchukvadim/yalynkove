// Every number on the page must agree with every other one, whatever the sources say.
// The checks read the finished page like a person would: they do not use the code that made the numbers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../worker/index.js';

const page=await (await worker.fetch(new Request('https://example.com/'))).text();
const script=page.match(/<script>([\s\S]*?)<\/script>/)[1].split('function refreshAll(){')[0];
class Clock extends Date{constructor(...a){super(...(a.length?a:[Clock.at]))}static now(){return Clock.at}}
const nodes={'#current-status':{},'#cards':{},'#checked':{}};
const ui=new Function('document','setInterval','fetch','Date',script+';return {render,set:x=>{lastGrid=x.grid;lastGridLog=x.log;lastAddress=x.address;lastNotices=x.notices}}')({querySelector:q=>nodes[q]||{}},()=>{},async()=>{throw Error()},Clock);

const min=t=>+t.slice(0,2)*60 + +t.slice(3);
const hhmm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const plain=html=>html.replace(/<br>/g,'\n').replace(/<[^>]*>/g,'');
const minutes=t=>{const m=/^(?:(\d+) год)? ?(?:(\d+) хв)?$/.exec(t.trim());assert(m&&(m[1]||m[2]),'тривалість: '+t);if(m[2])assert(+m[2]<60,t);return +(m[1]||0)*60 + +(m[2]||0)};

function check(now){
 const heroHtml=nodes['#current-status'].innerHTML,hero=plain(heroHtml.replace(/<\/(p|h2|div)>/g,'\n')),cards=nodes['#cards'].innerHTML.replace(/Увесь день/g,'00:00 — 00:00').split('</section>').slice(0,2);
 assert.doesNotMatch(plain(heroHtml+cards.join('')),/NaN|undefined|null|Invalid|-\d/);
 const days=cards.map((c,i)=>{
  const segments=[...c.matchAll(/class="segment([^"]*)" style="width:([\d.e-]+)%" title="(\d\d:\d\d) — (\d\d:\d\d) · ([^"]*?)( · фактично)?"/g)].map(m=>({look:m[1],width:+m[2],s:min(m[3]),e:min(m[4]),state:m[5]}));
  const items=[...c.matchAll(/<span(?: class="elapsed")?>(\d\d:\d\d) — (\?|\d\d:\d\d)(?:<small>([^<]*)<\/small>)?<\/span>/g)].map(m=>({s:min(m[1]),open:m[2]==='?',e:m[2]==='?'?now:(min(m[2])||1440),note:m[3]||''}));
  if(!segments.length){assert.equal(items.length,0);return null}
  let at=0;for(const x of segments){assert.equal(x.s,at);assert(x.e>x.s);assert(Math.abs(x.width-(x.e-x.s)/14.4)<1e-6);at=x.e}assert.equal(at,1440);
  at=-1;for(const x of items){assert(x.s>at||(x.s===at&&/можливе|але зараз воно є/.test(x.note+items[items.indexOf(x)-1].note))||x.s===at&&items[items.indexOf(x)-1].note.includes('можливе'),'перетин у списку');assert(x.e>=x.s&&x.e<=1440);at=x.e}
  const length=f=>segments.reduce((n,x)=>n+(f(x.state)?x.e-x.s:0),0),soft=t=>/можливе|мало б бути|але воно є/.test(t);
  const off=length(t=>t==='без світла'),on=length(t=>t==='зі світлом'),unsure=length(soft),blank=length(t=>t==='невідомо');
  assert.equal(off+on+unsure+blank,1440);
  // list against the strip; an open outage counts up to now (the minute of now included when it has only begun)
  const sure=items.filter(x=>!/можливе|але зараз воно є/.test(x.note)).reduce((n,x)=>n+x.e-x.s,0);
  assert(Math.abs(sure-off)<=(items.some(x=>x.open)?1:0),'список '+sure+' ≠ смуга '+off);
  const total=plain(c.match(/<p class="totals">([\s\S]*?)<\/p>/)?.[1]||'');
  if(blank){assert.doesNotMatch(total,/Разом/)}
  else{
   const read=word=>{const t=total.match(new RegExp(word+': (.*)'))[1],r=/^від (.*) до (.*)$/.exec(t);return r?[minutes(r[1]),minutes(r[2])]:[minutes(t),minutes(t)]};
   const dark=read('без світла'),lit=read('зі світлом');
   assert.deepEqual(dark,[off,off+unsure]);assert.deepEqual(lit,[on,on+unsure]);assert.equal(dark[0]+lit[1],1440);assert.equal(dark[1]+lit[0],1440);
  }
  return {segments,items,at:m=>segments.find(x=>m>=x.s&&m<x.e).state};
 });
 const state=m=>days[m>=1440?1:0]?.at(m%1440),dark=/Світла немає|світла немає/.test(hero.split('\n')[0]),light=/Світло є|світло є/.test(hero.split('\n')[0]);
 const place=/завтра/;
 if(days[0]){
  if(dark){const x=days[0].items.find(x=>x.s<=now&&x.e>=now&&!/не було|можливе/.test(x.note));assert(x,'немає поточного відключення у списку');assert.equal(days[0].items.filter(x=>x.open).length<=1,true);
   if(x.open)assert.doesNotMatch(hero,/з’явиться [^\n]*через/i);
  }
  if(light)assert(!days[0].items.some(x=>/зараз світла немає|зараз немає/.test(x.note)),'список каже, що світла немає');
 }
 const since=hero.match(/^з (\d\d:\d\d), вже (.*)$/m);
 if(since)assert.equal((min(since[1])+minutes(since[2]))%1440,now,'вже');
 for(const m of hero.matchAll(/(з’явиться|Наступне відключення|не буде|не бути)( завтра)? ?(завтра )?(?:о|до|з) (\d\d:\d\d)(?:, | · )через ([^\n]*)/gi)){
  const target=min(m[4])+(m[2]||m[3]?1440:0);
  assert.equal(now+minutes(m[5]),target,'через');
  if(state(target)===undefined)continue;
  if(/з’явиться/i.test(m[1])){
   assert.equal(state(target),'зі світлом','обіцяне світло о '+m[4]+' припадає на «'+state(target)+'»');
   for(let t=now;t<target;t++)assert.notEqual(state(t),'зі світлом','світло раніше обіцяного');
   if(target<1440)for(const x of days[0].items)assert(!(x.s<=target&&x.e>target),'обіцяне світло всередині відключення');
  }else{assert(/без світла|можливе/.test(state(target)));for(let t=now;t<target;t++)assert.equal(state(t),'зі світлом')}
 }
 const later=hero.match(/то наступне (завтра )?о (\d\d:\d\d)/);
 if(later)assert.equal(state(min(later[2])+(later[1]?1440:0)),'зі світлом');
 const notes=days[0]?.items.map(x=>x.note).join('\n')||'';
 const said=notes.match(/з’явиться (завтра )?(?:о|до) (\d\d:\d\d)/),top=hero.match(/з’явиться (завтра )?(?:о|до) (\d\d:\d\d)/i);
 if(said){assert(top);assert.equal((said[1]||'')+said[2],(top[1]||'')+top[2],'верх і список називають різний час')}
}

function random(seed){return()=>{seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function scenario(seed){
 const rnd=random(seed),pick=a=>a[Math.floor(rnd()*a.length)],chance=p=>rnd()<p;
 const start=Date.parse('2026-12-26T00:00:00+02:00'),edge=chance(.25)?pick([0,1,29,30,31,1438,1439]):Math.floor(rnd()*1440),now=start+edge*60000+Math.floor(rnd()*60)*1000;
 const date=i=>new Date(Date.parse('2026-12-26')+i*86400000).toISOString().slice(0,10);
 const slots=()=>{const r=[];let at=0,on=chance(.5);while(at<1440){const e=chance(.1)?1440:Math.min(1440,at+30*(1+Math.floor(rnd()*20)));r.push({start:hhmm(at),end:e===1440?'24:00':hhmm(e),on,...(!on&&chance(.12)?{possible:true}:{})});at=e;on=chance(.93)?!on:on}return r};
 const day=i=>chance(i?.6:.9)?{date:date(i),available:true,slots:slots(),...(chance(.2)?{stale:true}:{}),...(chance(.2)?{aged:true}:{})}:{date:date(i),available:false};
 // right after midnight the page may still hold yesterday's answer
 const days=chance(.05)?[day(-1),day(0)]:[day(0),day(1)];
 const iso=t=>new Date(t).toISOString(),log=[];
 let t=now-Math.floor(rnd()*40)*3600000-Math.floor(rnd()*3600)*1000,on=chance(.5);
 while(t<=now&&log.length<30){log.push({at:iso(t),grid:chance(.06)?null:on});on=!on;t+=Math.floor(rnd()*rnd()*600+.2)*60000+Math.floor(rnd()*60)*1000+1000}
 const seen=now-(chance(.75)?Math.floor(rnd()*120000):Math.floor(rnd()*20*3600000)),past=log.filter(e=>Date.parse(e.at)<=seen),last=past.at(-1);
 let grid=last&&last.grid!==null?{grid:last.grid,since:last.at,updated:iso(seen),unseen_from:past.at(-2)?.grid===null?past.at(-2).at:null}:null;
 if(chance(.06))grid=null;
 // the two sensor files are read at slightly different moments
 if(grid&&chance(.08))grid={grid:!grid.grid,since:iso(seen-Math.floor(rnd()*300000)),updated:iso(seen),unseen_from:null};
 const wall=t=>{const d=new Date(t+7200000).toISOString();return d.slice(11,16)+' '+d.slice(8,10)+'.'+d.slice(5,7)+'.'+d.slice(0,4)};
 const told=now-Math.floor(rnd()*8*3600000),address=chance(.4)?{available:true,outage:chance(.85),reason:'Екстрені відключення (аварійне)',restorationTime:chance(.1)?null:wall(told+Math.floor(rnd()*30*3600000)),updatedAt:wall(told),reportedAt:iso(told)}:chance(.5)?{available:false}:null;
 return {now,edge,days,log:chance(.06)?null:log,grid,address,emergency:chance(.35),notices:chance(.4)?[{kind:pick(['plan','emergency','accident','restored']),publishedAt:iso(now-Math.floor(rnd()*9*3600000))}]:null};
}
test('all numbers on the page agree in thousands of random situations',()=>{
 // SEEDS=from-to checks another part
 const [from,to]=(process.env.SEEDS||'1-3000').split('-').map(Number);
 for(let seed=from;seed<=to;seed++){
  const x=scenario(seed);Clock.at=x.now;ui.set(x);
  try{ui.render({days:x.days,emergency:x.emergency});check(x.edge)}
  catch(e){e.message='ситуація '+seed+', '+hhmm(x.edge)+': '+e.message+'\n'+plain(nodes['#current-status'].innerHTML.replace(/<\/(p|h2|div)>/g,'\n'))+plain((nodes['#cards'].innerHTML||'').replace(/<\/(p|h2|div|span)>|<small>/g,'\n'))+JSON.stringify(x);throw e}
 }
});
