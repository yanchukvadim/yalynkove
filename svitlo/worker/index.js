const SOURCE='https://bezsvitla.com.ua/kyivska-oblast/cherha-4-2';
// Open copies of the DTEK data in one format, asked together; the most recently collected one wins.
const MIRRORS=[
 ['osinniy/outage-data-ua-clean',5000],
 ['uapowerguardkit/outage-data-ua',5000], // formerly Baskerville42/outage-data-ua
 ['AlexSoft132/outage-data',5000],
 ['hasshowl/outage-schedules-ua',5000,'data','kyiv-region.json']
].flatMap(([repo,timeout,branch='main',path='data/kyiv-region.json'])=>{const link='https://github.com/'+repo+'/blob/'+branch+'/'+path;return [['https://raw.githubusercontent.com/'+repo+'/'+branch+'/'+path,timeout,link],['https://cdn.jsdelivr.net/gh/'+repo+'@'+branch+'/'+path,timeout,link]];});
const MAX_MIRROR_AGE=60*60*1000,MAX_SAVED_AGE=6*60*60*1000,MAX_AGED_MIRROR=30*60*60*1000;
const kyivDate=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
const time=minutes=>String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
function validateSlots(slots){
 const minutes=t=>/^\d{2}:\d{2}$/.test(t)&&Number(t.slice(3))<60?Number(t.slice(0,2))*60+Number(t.slice(3)):NaN;
 let cursor=0;
 for(const s of slots){const end=minutes(s.end);if(typeof s.on!=='boolean'||minutes(s.start)!==cursor||!Number.isFinite(end)||end<=cursor||end>1440)throw Error('Некоректні інтервали');cursor=end;}
 if(cursor!==1440)throw Error('Неповний графік');
 return slots;
}
export function parseSchedule(html,expected){
 const date=html.match(/data-date="(\d{4}-\d{2}-\d{2})"/)?.[1];
 const updated=html.match(/Оновлено:\s*<span[^>]*>([^<]+)/)?.[1]||null;
 const slots=[...html.matchAll(/class="bz-schedule-slot bz-schedule-slot--(on|off)[^"<>]*"[\s\S]*?class="bz-schedule-slot__time">\s*(\d\d:\d\d)\s*[–—-]\s*(\d\d:\d\d)/g)].map(m=>({on:m[1]==='on',start:m[2],end:m[3]}));
 if(date!==expected) return {date:expected,available:false,updated,reason:'Графік на цю дату ще не доступний'};
 if(!slots.length)return {date,available:false,updated,reason:'Не вдалося прочитати графік'};
 return {date,available:true,updated,slots:validateSlots(slots)};
}
export function parseMirror(data,expected,now=Date.now(),{maxAge=MAX_MIRROR_AGE,link=MIRRORS[0][2]}={}){
 if(data?.regionId!=='kyiv-region')throw Error('Інший регіон');
 const collected=Date.parse(data.lastUpdated),attempt=Date.parse(data.lastUpdateStatus?.at);
 if(!Number.isFinite(collected)||now-collected>maxAge||collected>now+300000||data.lastUpdateStatus?.ok!==true||!Number.isFinite(attempt)||now-attempt>maxAge||attempt>now+300000)throw Error('Джерело не оновлюється');
 const entry=Object.entries(data.fact?.data||{}).find(([stamp])=>/^\d{10}$/.test(stamp)&&kyivDate(Number(stamp)*1000)===expected);
 if(!entry)return {date:expected,available:false,code:'not-published',reason:'Графік на цю дату поки не підтверджений джерелами.'};
 const hours=entry[1]?.['GPV4.2'];
 if(!hours||Object.keys(hours).length!==24)throw Error('Неповний графік черги 4.2');
 const slots=[];
 const add=(start,end,on,possible=false)=>{const previous=slots.at(-1);if(previous&&previous.on===on&&Boolean(previous.possible)===possible&&previous.end===time(start))previous.end=time(end);else slots.push({start:time(start),end:time(end),on,...(possible?{possible:true}:{})});};
 for(let h=1;h<=24;h++){
  const start=(h-1)*60,end=h*60;
  switch(hours[h]){
   case 'yes':add(start,end,true);break;
   case 'no':add(start,end,false);break;
   case 'first':add(start,start+30,false);add(start+30,end,true);break;
   case 'second':add(start,start+30,true);add(start+30,end,false);break;
   case 'maybe':add(start,end,false,true);break;
   case 'mfirst':add(start,start+30,false,true);add(start+30,end,true);break;
   case 'msecond':add(start,start+30,true);add(start+30,end,false,true);break;
   default:throw Error('Невідомий стан графіка');
  }
 }
 return {date:expected,available:true,updated:data.fact.updateFact||data.fact.update||null,slots:validateSlots(slots),source:{name:'Дані ДТЕК · відкрита копія',url:link},fallback:true,collectedAt:data.lastUpdated};
}
// DTEK's own notice from the newest readable copy that carries it: during emergency cuts the hourly plan is not in force.
export function isEmergency(copies,now=Date.now()){
 const newest=copies.filter(d=>d?.regionId==='kyiv-region'&&'attention' in d&&d.lastUpdateStatus?.ok===true&&now-Date.parse(d.lastUpdated)<=MAX_SAVED_AGE&&Date.parse(d.lastUpdated)<=now+300000).sort((a,b)=>Date.parse(b.lastUpdated)-Date.parse(a.lastUpdated))[0];
 const text=String(newest?.attention?.text??'');
 return /(екстрен|аварійн)[а-яіїєґ’']*\s+відключен/i.test(text)&&!/скасован|завершен|повертаємо/i.test(text);
}
async function fetchText(url,fetcher,timeout=6000){
 const r=await fetcher(url,{headers:{Accept:'text/html, application/json'},signal:AbortSignal.timeout(timeout),cf:{cacheTtl:60,cacheEverything:true}});
 if(!r.ok)throw Error('HTTP '+r.status);
 const text=await r.text();if(text.length>2000000)throw Error('Завелика відповідь');return text;
}
export async function getSchedule({fetcher=fetch,now=Date.now(),cache=null,origin='https://khmilna-light.yanchuk-vadim.chatgpt.site'}={}){
 const ds=dates(now),checkedAt=new Date(now).toISOString();
 const primary=ds.map(async(date,i)=>{try{const d=parseSchedule(await fetchText(SOURCE+(i?'/grafik-na-zavtra':''),fetcher),date);return {...d,source:{name:'Без світла',url:SOURCE+(i?'/grafik-na-zavtra':'')}};}catch{return {date,available:false};}});
 let emergency=false;
 const mirror=(async()=>{
  const found=(await Promise.all(MIRRORS.map(async([url,timeout,link])=>{try{return {link,data:JSON.parse(await fetchText(url+'?v='+Math.floor(now/60000),fetcher,timeout))};}catch{return null;}}))).filter(m=>m&&Number.isFinite(Date.parse(m.data?.lastUpdated))).sort((a,b)=>Date.parse(b.data.lastUpdated)-Date.parse(a.data.lastUpdated));
  const pick=(date,maxAge)=>{let missing=null;for(const m of found){try{const d=parseMirror(m.data,date,now,{maxAge,link:m.link});if(d.available)return d;missing??=d;}catch{}}return missing||{date,available:false};};
  emergency=isEmergency(found.map(m=>m.data),now);
  return ds.map(date=>{const fresh=pick(date,MAX_MIRROR_AGE);if(fresh.available)return {fresh};const aged=pick(date,MAX_AGED_MIRROR);return {fresh,aged:aged.available?{...aged,aged:true}:null};});
 })();
 const [today,tomorrow,backup]=await Promise.all([...primary,mirror]);
 const days=await Promise.all([today,tomorrow].map(async(p,i)=>{
  const key=new Request(origin+'/__schedule-cache/v2/4.2/'+ds[i]);
  const fresh=p.available?p:backup[i].fresh.available?backup[i].fresh:null;
  if(fresh){const day={...fresh,checkedAt,stale:false};if(cache){try{await cache.put(key,Response.json(day,{headers:{'Cache-Control':'public, max-age=21600'}}));}catch{}}return day;}
  if(cache){try{const saved=await (await cache.match(key))?.json();if(saved?.available&&saved.date===ds[i]&&Number.isFinite(Date.parse(saved.checkedAt))&&now-Date.parse(saved.checkedAt)>=0&&now-Date.parse(saved.checkedAt)<=MAX_SAVED_AGE){validateSlots(saved.slots);return {...saved,stale:true};}}catch{}}
  // Copies stopped updating, but they hold DTEK's published schedule for this very date: show it with a warning.
  if(backup[i].aged)return {...backup[i].aged,checkedAt,stale:false};
  return {date:ds[i],available:false,reason:backup[i].fresh.code==='not-published'?'Графік на цю дату поки не підтверджений джерелами.':'Зараз усі джерела недоступні. Повторимо перевірку автоматично.'};
 }));
 return {days,checkedAt,...(emergency?{emergency}:{})};
}
// Node server has no Cloudflare caches: keep the last confirmed schedule in memory instead.
function memoryCache(limit=20){const entries=new Map();return {async match(k){return entries.get(k.url)?.clone();},async put(k,v){entries.delete(k.url);entries.set(k.url,v.clone());if(entries.size>limit)entries.delete(entries.keys().next().value);}};}
// Answers at once with a check up to 10 minutes old and re-checks the sources in the background.
export function createScheduleService({load=getSchedule,clock=Date.now,freshMs=60000,maxMs=600000}={}){
 let last=null,pending=null;
 const update=options=>pending??=load({...options,now:clock()}).then(d=>last=d).finally(()=>{pending=null;});
 return async options=>{
  const now=clock(),age=last?now-Date.parse(last.checkedAt):Infinity;
  const usable=age>=0&&age<=maxMs&&last.days[0].available&&dates(now).every((d,i)=>last.days[i].date===d);
  if(!usable)return update(options);
  if(age>freshMs)update(options).catch(()=>{});
  return last;
 };
}
const localCache=memoryCache(),scheduleService=createScheduleService();
const ADDRESS_SOURCE='https://www.dtek-krem.com.ua/ua/shutdowns';
const ADDRESS={city:'с. Хмільна',street:'вул. Кучерова',house:'6'};
// User-supplied operator screenshot. Never label this as a live automatic check.
export const ADDRESS_REPORT={available:true,outage:true,reason:'Екстрені відключення (аварійне, без застосування графіка)',startedAt:'19:43 30.12.2026',restorationTime:'03:43 31.12.2026',restorationAt:'2026-12-31T03:43:00+02:00',updatedAt:'00:20 31.12.2026',reportedAt:'2026-12-31T00:20:00+02:00',provenance:'screenshot'};
export function parseAddressStatus(payload){
 if(payload?.result!==true||!payload.data||!Object.hasOwn(payload.data,ADDRESS.house))throw Error('Адресу не знайдено');
 const entry=payload.data[ADDRESS.house];
 if(!entry||typeof entry!=='object'||!Array.isArray(entry.sub_type_reason)||!entry.sub_type_reason.includes('GPV4.2')||typeof entry.sub_type!=='string')throw Error('Непідтверджена адреса');
 const clean=value=>typeof value==='string'?plainText(value).slice(0,500):null;
 const reason=clean(entry.sub_type),startedAt=clean(entry.start_date),restorationTime=clean(entry.end_date);
 return {available:true,outage:Boolean(reason||startedAt),reason,startedAt,restorationTime,updatedAt:clean(payload.updateTimestamp),provenance:'live'};
}
export async function getAddressStatus({fetcher=fetch,now=Date.now(),cache=null,origin='https://khmilna-light.yanchuk-vadim.chatgpt.site'}={}){
 const checkedAt=new Date(now).toISOString(),key=new Request(origin+'/__address-cache/v1');
 let saved=null;
 if(cache){try{saved=await (await cache.match(key))?.json();}catch{}}
 if(saved&&now-Date.parse(saved.checkedAt)>=0&&now-Date.parse(saved.checkedAt)<120000)return {...saved,fromCache:true};
 try{
  const page=await fetcher(ADDRESS_SOURCE,{signal:AbortSignal.timeout(10000),headers:{Accept:'text/html','Accept-Language':'uk-UA,uk;q=0.9','User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'}});
  if(!page.ok)throw Error('page HTTP '+page.status);
  const html=await page.text();
  const meta=name=>html.match(new RegExp('<meta[^>]*name=["\u0027]'+name+'["\u0027][^>]*content=["\u0027]([^"\u0027]*)','i'))?.[1];
  const ajax=meta('ajaxUrl');if(!ajax)throw Error('no ajaxUrl, html '+html.length+' '+html.slice(0,120).replace(/\s+/g,' '));
  const endpoint=new URL(ajax,ADDRESS_SOURCE);if(endpoint.origin!==new URL(ADDRESS_SOURCE).origin)throw Error('Інше джерело');
  const body=new URLSearchParams({method:'getHomeNum'});
  [['city',ADDRESS.city],['street',ADDRESS.street],['updateFact','']].forEach(([name,value],i)=>{body.set('data['+i+'][name]',name);body.set('data['+i+'][value]',value);});
  const headers={'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest',Accept:'application/json',Referer:ADDRESS_SOURCE};
  const csrf=meta('csrf-token');if(csrf)headers['X-CSRF-Token']=csrf;
  const cookies=page.headers.getSetCookie?.().map(v=>v.split(';')[0]).join('; ');if(cookies)headers.Cookie=cookies;
  const r=await fetcher(endpoint.href,{method:'POST',body,headers,signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('ajax HTTP '+r.status);
  const result={...parseAddressStatus(await r.json()),checkedAt,source:ADDRESS_SOURCE,address:ADDRESS,stale:false};
  if(cache){try{await cache.put(key,Response.json(result,{headers:{'Cache-Control':'public, max-age=21600'}}));}catch{}}
  return result;
 }catch(err){
  const failReason=String(err?.message||err).slice(0,200);
  const freshSaved=saved&&now-Date.parse(saved.checkedAt)>=0&&now-Date.parse(saved.checkedAt)<6*3600000;
  const screenshotAge=now-Date.parse(ADDRESS_REPORT.reportedAt);
  const report=freshSaved?saved:screenshotAge>=0&&screenshotAge<6*3600000?ADDRESS_REPORT:null;
  return {...(report||{available:false}),stale:true,checkFailed:true,failReason,lastConfirmedAt:freshSaved?saved.checkedAt:null,checkedAt,source:ADDRESS_SOURCE,address:ADDRESS};
 }
}

const NOTICE_SOURCE='https://t.me/s/dtek_ua';
function plainText(value){return value.replace(/<br\s*\/?\s*>/gi,'\n').replace(/<[^>]*>/g,'').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>{const v=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return v>0&&v<=0x10ffff?String.fromCodePoint(v):''}).replace(/&(amp|lt|gt|quot|apos|nbsp|rsquo|lsquo|mdash|ndash);/g,(_,n)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',rsquo:'’',lsquo:'‘',mdash:'—',ndash:'–'}[n])).trim();}
export function parseNotices(html,now=Date.now()){
 const blocks=[...html.matchAll(/data-post="dtek_ua\/(\d+)"([\s\S]*?)(?=data-post="dtek_ua\/\d+"|$)/g)];
 if(!blocks.length)throw Error('Неможливо прочитати офіційний канал');
 const messages=[];
 for(const block of blocks){
 const raw=block[2].match(/<div\b[^>]*class="[^"]*tgme_widget_message_text[^"\n]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
 const publishedAt=block[2].match(/class="[^"]*tgme_widget_message_date[^"]*"[\s\S]*?<time[^>]*datetime="([^"]+)"/)?.[1];
 const ts=Date.parse(publishedAt);if(!raw||!Number.isFinite(ts)||ts>now+300000||now-ts>72*3600000)continue;
 const text=plainText(raw),t=text.toLowerCase();
 const region=/київщ|київськ[^\n.!?]{0,24}област/.test(t),district=/бучанськ/.test(t),local=/ялинков/.test(t)||(/хмільн/.test(t)&&region);
 if(!region&&!district&&!local)continue;
 if(/пояснюємо|чому у|чому в|чи ви знали/.test(t))continue;
 // Deliberately accept concrete operator reports, never generic mentions of outages.
 const emergency=/(?:застосовуються|застосовані|застосовано|введені|введено|запроваджені|запроваджено)[^.!?\n]{0,65}екстрен|екстрені відключення/.test(t);
 const accident=/фіксуються аварі|аварійні відключення|сталася аварія|сталась аварія|сталися аварії/.test(t);
 const restored=/повертається до графік|повертаємось до графік|повертаємося до графік|відновлено електропостачання|повернули світло|вдалося повернути|вдалося стабілізувати/.test(t);
 if(!emergency&&!accident&&!restored)continue;
 const scope=local?'settlement':district?'district':'region';
 const title=restored?'Повідомлення про відновлення':emergency?'Повідомлення про екстрені відключення':'Повідомлення про аварійні відключення';
 const reason=/атак|обстріл/.test(t)?'Оператор повідомляє про наслідки обстрілів.':/негод|погод/.test(t)?'Оператор повідомляє про вплив негоди.':null;
 messages.push({id:block[1],kind:restored?(/поверта\S*\s+до\s+графік/.test(t)?'plan':'restored'):emergency?'emergency':'accident',url:'https://t.me/dtek_ua/'+block[1],publishedAt,scope,area:local?'Хмільна / Ялинкове':district?'Бучанський район':'Київська область',title,reason,restorationTime:null,restorationNote:'Адресний прогноз відновлення тут не підтверджений.'});
 }
 return messages.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,3);
}
async function getNotices(){try{const r=await fetch(NOTICE_SOURCE,{signal:AbortSignal.timeout(15000),headers:{Accept:'text/html'},cf:{cacheTtl:120,cacheEverything:true}});if(!r.ok)throw Error();const messages=parseNotices(await r.text());return {available:true,checkedAt:new Date().toISOString(),messages,addressStatus:'unconfirmed',source:NOTICE_SOURCE};}catch(e){return {available:false,checkedAt:new Date().toISOString(),messages:[],addressStatus:'unavailable',source:NOTICE_SOURCE};}}

function dates(now=Date.now()){const today=kyivDate(now);const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return [today,d.toISOString().slice(0,10)];}
// Khmilna, Bucha district. Keep weather independent of outage data.
const WEATHER_URL='https://api.open-meteo.com/v1/forecast?latitude=50.4898&longitude=30.0402&current=temperature_2m,weather_code,is_day&temperature_unit=celsius&timeformat=unixtime&timezone=Europe%2FKyiv&forecast_days=1';
export function parseWeather(data,now=Date.now()){
 const current=data?.current,observedAt=current?.time*1000;
 const codes=[0,1,2,3,45,48,51,53,55,56,57,61,63,65,66,67,71,73,75,77,80,81,82,85,86,95,96,97,99];
 if(!current||!Number.isFinite(current.temperature_2m)||current.temperature_2m < -70||current.temperature_2m > 60||!codes.includes(current.weather_code)||![0,1].includes(current.is_day)||!Number.isFinite(observedAt)||observedAt>now+300000||now-observedAt>90*60000)throw Error('Погода недоступна');
 return {available:true,temperature:current.temperature_2m,code:current.weather_code,isDay:current.is_day===1,observedAt:new Date(observedAt).toISOString(),location:'Хмільна',source:'https://open-meteo.com/'};
}
export async function getWeather({fetcher=fetch,now=Date.now(),cache=null,origin='https://khmilna-light.yanchuk-vadim.chatgpt.site'}={}){
 const key=new Request(origin+'/__weather-cache/v1/khmilna');
 if(cache){try{const saved=await (await cache.match(key))?.json();const age=now-Date.parse(saved?.checkedAt),observedAge=now-Date.parse(saved?.observedAt);if(saved?.available&&age>=0&&age<600000&&observedAge>=-300000&&observedAge<=90*60000)return saved;}catch{}}
 try{
  const r=await fetcher(WEATHER_URL,{signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'},cf:{cacheTtl:600,cacheEverything:true}});
  if(!r.ok)throw Error();
  const weather={...parseWeather(await r.json(),now),checkedAt:new Date(now).toISOString()};
  if(cache){try{await cache.put(key,Response.json(weather,{headers:{'Cache-Control':'public, max-age=600'}}));}catch{}}
  return weather;
 }catch{return {available:false};}
}
const HTML=String.raw`<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#14221f"><title>Світло · КМ Ялинкове</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f7f3;color:#23392c;font:16px system-ui,-apple-system,sans-serif}main{max-width:620px;margin:auto;padding:38px 20px}.top{text-align:center}.top h1{margin:0;font-size:32px;font-weight:650;letter-spacing:-1px}.pines{display:block;width:100%;height:52px;opacity:.7;margin:12px 0 24px}.cards{display:grid;gap:16px}.card{background:#fff;border:1px solid #e5e9e0;border-radius:20px;padding:24px}.head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.head h2{font-size:20px;font-weight:600;margin:0}.date{font-size:13px;color:#7a8877}.label{font-size:12px;color:#7a8877;margin-top:22px}.off{font-size:32px;font-weight:650;letter-spacing:-1px;margin-top:8px}.off span{display:block;margin-top:6px}.updated{font-size:11px;color:#8c9788;margin:20px 0 0}.unknown{font-size:16px;color:#7b8576;line-height:1.6;margin:24px 0 6px}.actions{display:flex;align-items:center;justify-content:space-between;margin-top:22px;gap:12px}button{background:transparent;border:1px solid #d8dfd2;border-radius:10px;padding:9px 14px;color:#53694f;font:inherit;font-size:13px;cursor:pointer}button:disabled{opacity:.5}#checked{font-size:11px;color:#899581}.footer{font-size:11px;color:#8c9788;margin-top:22px;text-align:center}a{color:inherit;text-decoration:none}a:hover{text-decoration:underline}@media(max-width:500px){main{padding:28px 16px}.top h1{font-size:28px}.pines{height:42px;margin-bottom:20px}.card{padding:22px}.off{font-size:30px}.date{font-size:12px}}
#address-status{margin-bottom:18px}.address-card{padding:20px;border:1px solid #e3bd67;border-radius:16px;background:#fff5cc}.address-card h2{font-size:21px;margin:0 0 12px}.address-card p{font-size:16px;line-height:1.5;margin:8px 0}.address-card .address-meta{font-size:14px;color:#6c654b}.address-card a{text-decoration:underline}.address-card strong{font-weight:650}#notices{margin:0 0 18px}.notice-empty{font-size:12px;color:#7b8576;line-height:1.6;margin:0}.notice-item{padding:15px 17px;border:1px solid #e7d7bb;background:#faf5e9;border-radius:14px;margin-top:8px}.notice-item h3{font-size:15px;font-weight:600;margin:5px 0 8px}.notice-item p{font-size:12px;line-height:1.6;margin:4px 0;color:#6f715e}.notice-meta{font-size:11px;color:#86846d}.notice-item a,.notice-empty a{text-decoration:underline}.notice-disclaimer{font-size:11px;line-height:1.6;color:#7b8576;margin:9px 0 0}summary{font-size:13px;cursor:pointer;padding:6px 0;color:#64745a}
.source{display:block;margin-top:7px}.source a{text-decoration:underline}.stale{color:#996d2f}.off small{font-size:12px;font-weight:400;letter-spacing:0;display:block;margin-top:4px}.queue{font-size:12px;color:#7a8877;margin:8px 0 0}
.top{position:relative;isolation:isolate}.title-line{position:relative;width:max-content;margin:0 auto}.top h1{position:relative;z-index:1;text-shadow:0 1px 9px #f6f7f3b3}.weather-scene{position:absolute;z-index:0;pointer-events:none;width:148px;height:88px;left:-49px;top:-31px;opacity:0;transition:opacity .6s ease}.weather-scene.is-visible{opacity:.9}.weather-scene svg{display:block;width:100%;height:100%;overflow:visible}.weather-temp{position:absolute;left:calc(100% + 16px);top:8px;white-space:nowrap;font-size:19px;font-weight:500;letter-spacing:-.5px;color:#526b59;text-decoration:none;line-height:1.3;font-variant-numeric:tabular-nums}.weather-temp:empty{display:none}.weather-temp sup{font-size:10px;margin-left:1px;vertical-align:4px;font-weight:400}.weather-temp:focus-visible{outline:2px solid #526b59;outline-offset:4px;border-radius:3px}.weather-temp:hover{text-decoration:none;color:#23392c}.weather-drift{animation:weather-drift 9s ease-in-out infinite}.weather-fall{animation:weather-fall 1.8s linear infinite}.weather-fall:nth-child(2){animation-delay:-.6s}.weather-fall:nth-child(3){animation-delay:-1.2s}@keyframes weather-drift{50%{transform:translateX(5px)}}@keyframes weather-fall{0%{opacity:0;transform:translateY(-3px)}30%{opacity:.8}100%{opacity:0;transform:translateY(7px)}}@media(max-width:500px){.weather-scene{width:126px;height:78px;left:-37px;top:-27px}.weather-temp{font-size:17px;top:7px;left:calc(100% + 12px)}}@media(max-width:380px){.weather-temp{left:auto;right:-34px;top:-15px;font-size:15px}.weather-temp sup{font-size:9px;vertical-align:3px}}@media(prefers-reduced-motion:reduce){.weather-scene{transition:none}.weather-drift,.weather-fall{animation:none}}

:root{color-scheme:dark}body{background:#0c1915;color:#e2ebe4;font:20px system-ui,-apple-system,sans-serif}main{max-width:1024px;padding:54px 25px 80px}.top h1{font-size:50px;font-weight:750;letter-spacing:-1.7px;text-shadow:none}.queue{font-size:21px;color:#95a89b;margin:12px 0 0}.pines{height:84px;width:84%;margin:24px auto 32px;opacity:1;color:#5d946b}.pines g[color="#aabb9e"]{color:#345840}.pines g[color="#46664d"]{color:#5b9167}.pines>path{stroke:#254331}.weather-temp{color:#a8c3ae;top:18px}.weather-temp:hover{color:#e2ebe4}.weather-temp:focus-visible{outline-color:#a8c3ae}@media(max-width:600px){.weather-temp{font-size:17px;top:9px;left:calc(100% + 10px)}.weather-scene{width:126px;height:78px;left:-37px;top:-27px}}@media(max-width:380px){.weather-temp{left:auto;right:-32px;top:-15px;font-size:15px}}.cards{gap:24px}.card{background:#15251e;border:1px solid #263c30;border-radius:32px;padding:38px 36px 34px}.head h2{font-size:32px;font-weight:650}.date{font-size:20px;color:#96aa9c}.label{font-size:19px;color:#95a89b;margin-top:36px}.off{font-size:44px;font-weight:750;letter-spacing:-1px;margin:18px 0 28px}.off span{margin-top:18px}.off .elapsed{color:#697b70}.off small{font-size:16px}.unknown{font-size:23px;color:#96aa9c;line-height:1.7;margin:28px 0 8px}.totals{color:#95a89b;font-size:20px;margin:30px 0 0}.timeline{height:43px;border-radius:14px;overflow:hidden;display:flex;margin-top:34px;position:relative;background:#293b30}.segment{height:100%;background:#60986d}.segment.unsure{background:repeating-linear-gradient(45deg,#60986d 0 5px,#e2a144 5px 10px)}.segment.cut{background:#e2a144}.segment.possible{background:repeating-linear-gradient(45deg,#e2a144 0 6px,#ad7e3a 6px 12px)}.now-marker{position:absolute;top:0;bottom:0;border-left:3px solid #f3e9cb}.ticks{display:flex;justify-content:space-between;color:#96aa9c;font-size:16px;margin-top:9px}.hero{border:1px solid #3b3926;border-radius:36px;padding:42px 24px;text-align:center;background:#2a2518;margin:0 0 22px}.hero h2{margin:0;font-size:54px;letter-spacing:-1.4px;color:#e2a144;line-height:1.25}.hero p{color:#9bac9e;font-size:25px;margin:10px 0 0}.hero p strong{color:#e2ebe4;font-weight:500}.hero.on{background:#182d21;border-color:#2e4936}.hero.on h2{color:#7db78a}.updated{font-size:15px;color:#93a698;margin-top:20px}.updated:empty{display:none}.actions{justify-content:center;margin-top:36px}.actions button{font-size:15px;color:#96aa9c;border-color:#34513f}#checked{font-size:17px;color:#96aa9c}.footer{font-size:18px;line-height:1.9;color:#96aa9c;margin:8px 0}.footer a{text-decoration:underline}#address-status,#notices{margin-top:20px;margin-bottom:0}.address-card,.notice-item{background:#15251e;border-color:#304536;color:#d6e2d8}.address-card .address-meta,.notice-item p,.notice-meta,summary,.notice-empty,.notice-disclaimer{color:#96aa9c}.notice-empty{font-size:15px}.address-card p{font-size:16px}.address-card h2{font-size:19px}
@media(max-width:600px){main{padding:32px 18px 48px}.top h1{font-size:34px}.queue{font-size:16px}.pines{height:64px;width:95%;margin:22px auto}.hero{padding:30px 16px;border-radius:25px}.hero h2{font-size:30px;letter-spacing:-.7px}.hero p{font-size:18px;line-height:1.5}.card{padding:25px 22px;border-radius:25px}.head{align-items:center}.head h2{font-size:25px}.date{font-size:14px;text-align:right}.off{font-size:32px}.label,.totals{font-size:16px}.timeline{height:31px;margin-top:27px}.ticks{font-size:14px}.unknown{font-size:18px}.footer{font-size:14px}.actions{flex-wrap:wrap}#checked{font-size:14px}}
.status-caption{font-size:15px;color:#95a89b;margin-top:12px}.hero .status-line{margin-top:14px}.status-line strong,.status-line span{white-space:nowrap}.status-caption{text-wrap:balance}</style></head><body><main><div class="top"><div><div class="title-line"><div id="weather-scene" class="weather-scene" aria-hidden="true"></div><h1>КМ Ялинкове</h1><a id="weather-temp" class="weather-temp" href="https://open-meteo.com/" target="_blank" rel="noopener" aria-label="Погода у Хмільній · Open-Meteo"></a></div><p class="queue">Черга 4.2 · Хмільна, Київська область</p></div></div><svg class="pines" viewBox="0 0 740 80" aria-hidden="true" focusable="false"><defs><g id="pine"><path d="M30 77V11" stroke="currentColor" stroke-width="3"/><path d="M30 5 16 26 23 24 10 43 20 40 5 60Q30 71 55 60L40 40 50 43 37 24 44 26Z" fill="currentColor"/><g fill="none" stroke="#dcebe3" stroke-linecap="round" stroke-linejoin="round"><path d="M26 12 30 6 34 12" stroke-width="3.2"/><path d="M19 24q5 2 9-1m7 0 6 2" stroke-width="3"/><path d="M14 40q6 3 12 0m10-1q4 3 10 3" stroke-width="3.5"/><path d="M9 58q7 4 15 3m14-1q6 1 12-1" stroke-width="4"/></g></g></defs><path d="M0 76Q130 62 265 76T520 72T740 76" fill="none" stroke="#bdcbb8"/><g color="#aabb9e"><use href="#pine" transform="translate(15 18) scale(.75)"/><use href="#pine" transform="translate(80 30) scale(.6)"/><use href="#pine" transform="translate(560 23) scale(.7)"/><use href="#pine" transform="translate(670 26) scale(.65)"/></g><g color="#46664d"><use href="#pine" transform="translate(39 0)"/><use href="#pine" transform="translate(615 6) scale(.9)"/></g></svg><section id="current-status" class="hero" aria-live="polite"><h2>Перевіряю графік…</h2><p>Черга 4.2</p></section><div id="cards" class="cards" aria-live="polite"><p class="unknown">Завантажую графік…</p></div><div class="actions"><button id="refresh">Оновити</button><span id="checked"></span></div><p class="footer">Час київський · графік може змінюватися<br><a href="https://www.dtek-krem.com.ua/ua/shutdowns" target="_blank" rel="noopener">Перевірити адресу в ДТЕК ↗</a> · <a href="https://t.me/dtek_ua" target="_blank" rel="noopener">Telegram ДТЕК</a></p><details id="operational"><summary>Повідомлення ДТЕК за адресою і в області</summary><aside id="address-status" aria-live="polite"></aside><aside id="notices" aria-live="polite"></aside></details></main><script>
const $=s=>document.querySelector(s),min=t=>+t.slice(0,2)*60 + +t.slice(3),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const WEATHER_ENDPOINT=${JSON.stringify(WEATHER_URL)};
${parseWeather.toString()}
const WEATHER_MAX_AGE=90*60000;
let lastWeather=null,weatherLoading=false;
function weatherVisual(code,isDay){
 let kind='cloud',label='Хмарно';
 if(code===0||code===1){kind=isDay?'sun':'moon';label=isDay?'Ясно':'Ясна ніч'}
 else if(code===2){kind=isDay?'partly':'partly-night';label='Мінлива хмарність'}
 else if(code===45||code===48){kind='fog';label='Туман'}
 else if([51,53,55,56,57].includes(code)){kind='drizzle';label='Мряка'}
 else if([61,63,65,66,67,80,81,82].includes(code)){kind='rain';label=[66,67].includes(code)?'Крижаний дощ':'Дощ'}
 else if([71,73,75,77,85,86].includes(code)){kind='snow';label='Сніг'}
 else if([95,96,97,99].includes(code)){kind='storm';label='Гроза'}
 const sun='<g fill="#eed49a" stroke="#ddbb70" stroke-width="1.7" stroke-linecap="round"><circle cx="49" cy="32" r="16"/><path d="M49 7v-5m0 60v-5M24 32h-5m60 0h-5M31 14l-4-4m44 44-4-4M31 50l-4 4m44-44-4 4" fill="none"/></g>';
 const moon='<path d="M75 43A23 23 0 0 1 45 13a23 23 0 1 0 30 30Z" fill="#d1dce1" stroke="#9eb4bd" stroke-width="1.5"/><path d="m88 12 1.6 4.4L94 18l-4.4 1.6L88 24l-1.6-4.4L82 18l4.4-1.6Z" fill="#a9bdc0"/>';
 const cloud='<g class="weather-drift"><path d="M29 51c-13 0-13-19 0-20 1-14 21-19 29-7 10-7 23 0 23 11 17-1 21 22 3 23H32" fill="#dce4df" stroke="#b2c4b9" stroke-width="1.5" stroke-linejoin="round"/></g>';
 let art=kind==='sun'?sun:kind==='moon'?moon:(kind==='partly'?sun:kind==='partly-night'?moon:'')+cloud;
 if(kind==='rain'||kind==='drizzle')art+='<g stroke="#85aebb" stroke-width="2.4" stroke-linecap="round">'+[42,59,76].map((x,i)=>'<path class="weather-fall" style="animation-delay:-'+(i*.6)+'s" d="M'+x+' 64l-3 '+(kind==='rain'?9:4)+'"/>').join('')+'</g>';
 if(kind==='snow')art+='<g stroke="#91aeb0" stroke-width="1.3" stroke-linecap="round">'+[40,59,78].map((x,i)=>'<path class="weather-fall" style="animation-delay:-'+(i*.6)+'s" d="M'+x+' 64v10m-4-7 8 4m-8 0 8-4"/>').join('')+'</g>';
 if(kind==='storm')art+='<path d="m59 59-8 12h8l-5 12 18-17h-9l5-7Z" fill="#dfc377"/>';
 if(kind==='fog')art+='<g stroke="#aebfb5" stroke-width="2" stroke-linecap="round"><path d="M28 65h57m-47 7h62m-68 7h45"/></g>';
 return {label,svg:'<svg viewBox="0 0 148 88" xmlns="http://www.w3.org/2000/svg" fill="none">'+art+'</svg>'};
}
function renderWeather(data){
 const scene=$('#weather-scene'),temp=$('#weather-temp'),age=Date.now()-Date.parse(data?.observedAt);
 if(!data?.available||!Number.isFinite(data.temperature)||!Number.isFinite(age)||age < -300000||age>WEATHER_MAX_AGE){scene.classList.remove('is-visible');scene.innerHTML='';temp.textContent='';temp.removeAttribute('title');return;}
 const visual=weatherVisual(data.code,data.isDay),rounded=Math.round(data.temperature),formatted=(rounded>0?'+':rounded<0?'−':'')+Math.abs(rounded)+'°';
 scene.innerHTML=visual.svg;scene.classList.add('is-visible');temp.innerHTML=formatted+'<sup>C</sup>';
 const stamp=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit'}).format(new Date(data.observedAt));
 const description='Хмільна · '+visual.label+' · '+formatted+'C · станом на '+stamp+' · Open-Meteo';temp.title=description;temp.setAttribute('aria-label',description);
}
async function refreshWeather(){
 if(weatherLoading)return;weatherLoading=true;
 try{
 let data;
 try{const r=await fetch('/api/weather',{cache:'no-store',signal:AbortSignal.timeout(9000)});if(!r.ok)throw Error();data=await r.json();if(!data.available)throw Error()}
 catch{const r=await fetch(WEATHER_ENDPOINT,{signal:AbortSignal.timeout(7000)});if(!r.ok)throw Error();data=parseWeather(await r.json())}
 lastWeather=data;renderWeather(data);
 }catch{renderWeather(lastWeather)}finally{weatherLoading=false}
}
setInterval(()=>renderWeather(lastWeather),60000);

let lastSchedule=null;
function currentMinute(){const t=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());return min(t)}
function kyivMinute(iso){const t=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(iso));return min(t)}
function kyivDate(iso){return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso))}
function hhmm(m){return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
function withFact(d,log,nowMin,until=null){
 if(!d.available||!Array.isArray(log)||!log.length)return null;
 const a=new Array(1440);for(const s of d.slots)for(let m=min(s.start);m<min(s.end);m++)a[m]={on:s.on,possible:!!s.possible,fact:false};
 let factFrom=null;
 for(let k=0;k<log.length;k++){
  const e=log[k],t0=Date.parse(e.at),t1=k+1<log.length?Date.parse(log[k+1].at):Date.now();
  if(typeof e.grid!=='boolean')continue;
  const d0=kyivDate(t0),d1=kyivDate(t1);if(d1<d.date||d0>d.date)continue;
  const m0=d0<d.date?0:kyivMinute(t0),m1=Math.min(nowMin,d1>d.date?1440:kyivMinute(t1)+(k+1<log.length?0:1));
  for(let m=m0;m<m1&&m<1440;m++)a[m]={on:e.grid,possible:false,fact:true};
  if(m1>m0)factFrom=factFrom===null?m0:Math.min(factFrom,m0);
 }
 if(factFrom===null)return null;
 // an outage the plan does not have is counted only up to now: nobody knows its end
 // light during a planned cut: the cut is over only if the light came back in its last hour; otherwise the cut may just be late, the plan stays
 const last=log[log.length-1];
 if(typeof last.grid==='boolean'&&kyivDate(Date.now())===d.date){const cur=d.slots.find(s=>nowMin>=min(s.start)&&nowMin<min(s.end));if(cur&&(!last.grid?!cur.on:cur.on||(kyivDate(last.at)===d.date&&kyivMinute(last.at)>min(cur.start)&&min(cur.end)-nowMin<=60)))for(let m=nowMin;m<min(cur.end);m++)a[m]={on:last.grid,possible:false,fact:false};}
 // no light now: DTEK's time for the address moves the end of this outage; without it a planned light that did not come is only a chance
 if(last.grid===false&&kyivDate(Date.now())===d.date){
  if(until!==null){
   for(let m=nowMin;m<Math.min(1440,until);m++)a[m]={on:false,possible:false,fact:false};
   const cut=until<1440?d.slots.find(s=>until>=min(s.start)&&until<min(s.end)):null;
   if(cut&&!cut.on)for(let m=until;m<min(cut.end);m++)a[m]={on:true,possible:false,fact:false};
  }else{const cur=d.slots.find(s=>nowMin>=min(s.start)&&nowMin<min(s.end));if(cur?.on)for(let m=nowMin;m<min(cur.end);m++)a[m]={on:true,possible:false,fact:false,unsure:true};}
 }
 const slots=[];for(let m=0;m<1440;m++){const x=a[m]||{on:true,possible:false,fact:false},l=slots[slots.length-1];if(l&&l.on===x.on&&!l.unsure===!x.unsure&&l.possible===x.possible&&l.fact===x.fact)l.e=m+1;else slots.push({s:m,e:m+1,...x});}
 // merge neighbours with the same on/off for the off-list (fact and plan pieces of one outage read as one)
 return {factFrom,factTo:nowMin,slots:slots.map(x=>({start:hhmm(x.s),end:x.e===1440?'24:00':hhmm(x.e),on:x.on,possible:x.possible,fact:x.fact,...(x.unsure?{unsure:true}:{})}))};
}
function joinSlots(sl){const r=[];for(const s of sl){const l=r[r.length-1];if(l&&l.on===s.on&&!!l.possible===!!s.possible)l.end=s.end;else r.push({...s});}return r}
function duration(n){return n>0&&n<60?n+' хв':Math.floor(n/60)+' год'+(n%60?' '+n%60+' хв':'')}
// Find the next actual state change across consecutive published days.
function nextTransition(days,slot,now,dates=currentDates()){
 let end=now;
 for(let i=0;i<days.length;i++){
  const day=days[i];
  if(!day.available||day.date!==dates[i])return null;
  for(const part of day.slots){
   const start=i*1440+min(part.start),stop=i*1440+min(part.end);
   if(stop<=now)continue;
   if(start>end)return null;
   if(part.on!==slot.on||Boolean(part.possible)!==Boolean(slot.possible))return {minute:start,time:part.start,tomorrow:i>0,on:part.on,possible:Boolean(part.possible)};
   end=stop;
  }
 }
 return null;
}
// When the light is planned to be back: skips a confirmed outage turning into a possible one.
function nextLight(days,slot,now){let t=nextTransition(days,slot,now);while(t&&!t.on)t=nextTransition(days,t,t.minute);return t}
function clockAt(iso){
 const day=kyivDate(iso);
 return (day===currentDates()[0]?'':new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',day:'numeric',month:'long'}).format(new Date(iso))+' ')+hhmm(kyivMinute(iso));
}
const EMERGENCY='Діють екстрені відключення: графік зараз не працює, світло можуть дати або вимкнути будь-коли.';
// DTEK's forecast for this very address: the outage of now, reported after the light went off, its time not passed yet.
function addressBack(g,now,data){
 const d=lastAddress,m=d?.available&&d.outage&&/^(\d\d:\d\d) (\d\d)\.(\d\d)\.(\d{4})$/.exec(d.restorationTime||'');
 if(!m||g.grid||!(Date.parse(d.reportedAt||d.lastConfirmedAt||d.checkedAt)>=Date.parse(g.since)))return null;
 const days=Math.round((Date.parse(m[4]+'-'+m[3]+'-'+m[2])-Date.parse(currentDates()[0]))/86400000),minute=days*1440+min(m[1]);
 if(minute<=now||days>1)return null;
 // The plan is in force and has a cut at that very time: the two messages disagree, so that time is not promised.
 const plan=data.emergency?null:data.days[days]?.slots?.find(s=>min(m[1])>=min(s.start)&&min(m[1])<min(s.end));
 return {clash:plan&&!plan.on?plan:null,minute,time:m[1],tomorrow:days===1,reason:String(d.reason||'').split('(')[0].trim(),asOf:(d.updatedAt||'').split(' ')[0]};
}
// DTEK's channel said "back to the schedules" and has not announced emergency cuts since: newer than the notice in the copies.
var lastNotices=null;
function backToPlan(){const m=(lastNotices||[]).find(x=>x.kind==='plan'||x.kind==='emergency');return m?.kind==='plan'&&Date.now()-Date.parse(m.publishedAt)<21600000}
function clashNote(g,data,now){
 const a=addressBack(g,now,data);
 return a?.clash?'<div class="status-caption stale">ДТЕК'+(a.asOf?' о '+esc(a.asOf):'')+' писав про екстрене відключення до '+esc(a.time)+', але на цей час за графіком світла не буде.</div>':'';
}
function sensorStatus(g,data,slot,now){
 const strong=t=>'<strong>'+esc(t)+'</strong>',passed=Math.max(1,Math.floor((Date.now()-Date.parse(g.since))/60000));
 const planned=(t,word)=>(t.tomorrow?'завтра ':'')+word+' '+strong(t.time)+', <span>через '+strong(duration(t.minute-now))+'</span>';
 // unseen_from: the sensor was blind until g.since, so the moment of the change is not known
 const lines=[g.unseen_from?'змінилося між '+strong(clockAt(g.unseen_from))+' і '+strong(clockAt(g.since))+', <span>датчик тоді не працював</span>':'з '+strong(clockAt(g.since))+', <span>вже '+strong(duration(passed))+'</span>'];
 if(!g.grid){
  const back=slot&&!slot.on?nextLight(data.days,slot,now):null,addr=addressBack(g,now,data);
  if(addr&&!addr.clash){
   lines.push('Орієнтовно з’явиться '+planned(addr,'до'));
   return lines.map(l=>'<p class="status-line">'+l+'</p>').join('')+(addr.reason?'<div class="status-caption stale">Причина: '+esc(addr.reason)+'</div>':'')+'<div class="status-caption">Зараз — за датчиком удома, час появи — за повідомленням ДТЕК для цієї адреси'+(addr.asOf?', станом на '+esc(addr.asOf):'')+'</div>';
  }
  if(!back&&slot?.on&&!data.emergency){
   const end=nextTransition(data.days,slot,now),later=end?nextLight(data.days,slot,now):null;
   lines.push('За графіком світло вже мало б бути'+(end?', <span>з '+strong(slot.start)+' до '+strong((end.tomorrow?'завтра ':'')+end.time)+'</span>':''));
   if(later)lines.push('Якщо не з’явиться, то наступне <span>'+(later.tomorrow?'завтра ':'')+'о '+strong(later.time)+'</span>');
  }else lines.push(back?(data.emergency?'Орієнтовно з’явиться ':'З’явиться ')+planned(back,'о'):slot?.on?'За графіком світло вже мало б бути':'Час появи світла поки не відомий');
 }else{
  const next=slot?.on?nextTransition(data.days,slot,now):null;
  const cutEnd=slot&&!slot.on&&!slot.possible?nextLight(data.days,slot,now):null;
  if(cutEnd)lines.push('За графіком світла немає <span>з '+strong(slot.start)+' до '+strong((cutEnd.tomorrow?'завтра ':'')+cutEnd.time)+'</span>');
  if(next)lines.push((next.possible?'Світла може не бути ':data.emergency?'Орієнтовно світла не буде ':'Світла не буде ')+planned(next,'з'));
 }
 return lines.map(l=>'<p class="status-line">'+l+'</p>').join('')+(data.emergency?'<div class="status-caption stale">'+EMERGENCY+'</div>':'')+clashNote(g,data,now)+'<div class="status-caption">Зараз — за датчиком удома, далі — за '+(data.days[0].stale||data.days[0].aged?'останнім відомим ':'')+'графіком ДТЕК</div>';
}
function render(data){
 lastSchedule=data;
 if(data.emergency&&backToPlan())data={...data,emergency:false};
 const now=currentMinute(),today=data.days[0],valid=today.available&&today.date===currentDates()[0];
 const slot=valid?today.slots.find(s=>now>=min(s.start)&&now<min(s.end)):null,hero=$('#current-status');
 hero.className='hero'+(slot?.on?' on':'');
 const g=lastGrid&&typeof lastGrid.grid==='boolean'&&Date.now()-Date.parse(lastGrid.updated)<600000?lastGrid:null;
 if(g){
  hero.className='hero'+(g.grid?' on':'');
  hero.innerHTML='<h2>• '+(g.grid?'Світло є':'Світла немає')+'</h2>'+sensorStatus(g,data,slot,now);
 }else{
 const repair=lastAddress&&lastAddress.available&&lastAddress.outage&&(!lastAddress.restorationAt||Date.now()<Date.parse(lastAddress.restorationAt))?lastAddress:null;
 if(repair){hero.className='hero';hero.innerHTML='<h2>• Зараз світла немає</h2><p>'+esc(repair.reason||'Відключення за адресою')+(repair.restorationTime?' · відновлення орієнтовно до <strong>'+esc(repair.restorationTime.split(' ')[0])+'</strong>':'')+'</p><div class="status-caption">Повідомлення ДТЕК за адресою, не за графіком</div>';}
 else{
 const next=slot?nextTransition(data.days,slot,now):null;
 hero.innerHTML=slot?'<h2>• '+(slot.possible?'Можливе відключення':slot.on?'Зараз світло є':'Зараз світла немає')+'</h2><p>'+(next?(slot.on?'Наступне відключення':'Світло з’явиться')+(next.tomorrow?' завтра':'')+' о <strong>'+esc(next.time)+'</strong> · через '+duration(next.minute-now):(slot.on?'Час наступного відключення ще не відомий':'Час появи світла ще не відомий'))+'</p><div class="status-caption">За графіком ДТЕК</div>':'<h2>Статус не підтверджений</h2><p>'+'Очікую актуальний графік'+'</p>';if(data.emergency)hero.innerHTML+='<div class="status-caption stale">'+EMERGENCY+'</div>';}}
 const addr0=g?addressBack(g,now,data):null,addr=addr0?.clash?null:addr0;
 $('#cards').innerHTML=data.days.map((d0,i)=>{
 const fx=!i&&valid?withFact(d0,lastGridLog,now,addr?addr.minute:null):null,d=fx?{...d0,slots:fx.slots}:d0,offSlots=fx?joinSlots(fx.slots):d.slots;
 const f=new Intl.DateTimeFormat('uk-UA',{weekday:'long',day:'numeric',month:'long'}).format(new Date(d.date+'T12:00:00Z'));
 const off=offSlots?.filter(s=>!s.on)||[],total=off.reduce((n,s)=>n+min(s.end)-min(s.start),0),unsure=fx?fx.slots.filter(s=>s.unsure).reduce((n,s)=>n+min(s.end)-min(s.start),0):0,sum=(a,b)=>unsure?'від '+duration(a)+' до '+duration(b):duration(a);
 const timeline=d.available?'<div class="timeline" role="img" aria-label="Добова шкала: бурштиновий — без світла, зелений — зі світлом">'+d.slots.map(s=>'<div class="segment '+(!s.on?'cut':'')+(s.possible?' possible':'')+(s.unsure?' unsure':'')+(s.fact?' fact':'')+'" style="width:'+((min(s.end)-min(s.start))/1440*100)+'%" title="'+esc(s.start+' — '+s.end+(s.unsure?' · за графіком мало б бути світло':s.on?' · зі світлом':' · без світла')+(s.fact?' · фактично':''))+'"></div>').join('')+(!i&&valid?'<div class="now-marker" style="left:'+now/1440*100+'%"></div>':'')+'</div><div class="ticks"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>':'';
 return '<section class="card"><div class="head"><h2>'+['Сьогодні','Завтра'][i]+'</h2><div class="date">'+esc(f)+'</div></div>'+(!i&&data.emergency?'<p class="notice-empty stale">'+EMERGENCY+' Години нижче орієнтовні.</p>':'')+(d.stale||d.aged?'<p class="notice-empty stale">Останній відомий графік. Новіших даних від ДТЕК поки немає, тож він міг змінитися.</p>':'')+timeline+(d.available?'<div class="label">'+(i?'За графіком світла не буде':'Години без світла')+'</div><div class="off">'+(off.length?off.map(s=>{const late=!i&&fx&&g?.grid&&slot&&!slot.on&&min(s.start)===now,overdue=!i&&fx&&!addr&&slot?.on&&g&&!g.grid&&min(s.end)===now,past=!i&&!overdue&&min(s.end)<=now,current=!i&&!past&&min(s.start)<=now;
  const note=s.possible?'можливе відключення':i?'':late?'за графіком світла немає, але зараз воно є':past?(fx?'світла не було':'за графіком світла не було'):current&&addr?'зараз світла немає, орієнтовно з’явиться '+(addr.tomorrow?'завтра ':'')+'до '+esc(addr.time):overdue?'зараз світла немає, хоча за графіком має бути до '+(slot.end==='24:00'?'00:00':slot.end):current?(data.emergency?'зараз світла немає, час появи орієнтовний':'зараз світла немає, з’явиться за графіком'):'за графіком світла не буде';
  return '<span'+(past?' class="elapsed"':'')+'>'+esc(late&&Date.parse(g.since)<=Date.now()-(now-min(slot.start))*60000?slot.start:s.start)+' — '+(overdue?'?':esc(s.end==='24:00'?'00:00':s.end))+(note?'<small>'+note+'</small>':'')+'</span>';}).join(''):'Відключень немає')+'</div><p class="totals">'+'Разом за день<br>без світла: '+sum(total,total+unsure)+'<br>зі світлом: '+sum(1440-total-unsure,1440-total)+'</p>':'<p class="unknown">'+esc(i?data.days[0].stale||data.days[0].aged?'Графіка на завтра поки немає: нові дані від ДТЕК не надходять. З’явиться тут, щойно надійдуть.':'Графік на цю дату ще не опублікований. Зазвичай ДТЕК публікує його ввечері напередодні.':d.reason||'Графік ще не опублікований')+'</p>')+(d.updated?'<p class="updated">ДТЕК оновив '+esc(d.updated)+'</p>':'')+'</section>';
 }).join('');
 $('#checked').textContent='Дані перевірено '+new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(data.checkedAt||Date.now()));
}
setInterval(()=>{if(lastSchedule)render(lastSchedule)},60000);
function keepLastSchedule(data){
 let saved={};try{saved=JSON.parse(localStorage.getItem('schedule-4.2-v2')||'{}')}catch{}
 data.days=data.days.map(d=>{
  if(d.available&&!d.stale){saved[d.date]=d;return d}
  const last=saved[d.date],age=Date.now()-Date.parse(last?.checkedAt);
  return !d.available&&last?.available&&Number.isFinite(age)&&age>=0&&age<=21600000?{...last,stale:true}:d;
 });
 const active=Object.fromEntries(data.days.filter(d=>d.available).map(d=>[d.date,d]));
 try{localStorage.setItem('schedule-4.2-v2',JSON.stringify(active))}catch{}
 return data;
}
function currentDates(){const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const tomorrow=new Date(today+'T12:00:00Z');tomorrow.setUTCDate(tomorrow.getUTCDate()+1);return [today,tomorrow.toISOString().slice(0,10)];}

var lastAddress=null;
var lastGrid=null,lastGridLog=null;
async function refreshGrid(){
 try{const r=await fetch('/api/grid.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});if(r.ok)lastGrid=await r.json();}catch{}
 try{const r=await fetch('/api/grid-log.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});if(r.ok)lastGridLog=await r.json();}catch{}
 if(lastSchedule)render(lastSchedule);
}
refreshGrid();setInterval(refreshGrid,60000);
async function refreshAddress(){
 const box=$('#address-status');
 try{
  const r=await fetch('/api/address-status',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error();const d=await r.json();lastAddress=d;if(lastSchedule)render(lastSchedule);
  const link='<a href="https://www.dtek-krem.com.ua/ua/shutdowns" target="_blank" rel="noopener">Перевірити в ДТЕК</a>';
  if(!d.available){box.innerHTML='<section class="address-card"><h2>Повідомлення за адресою</h2><p>Не вдалося перевірити повідомлення ДТЕК. Аварійне відключення можливе навіть поза графіком.</p><p class="address-meta">Хмільна · Кучерова, 6 · '+link+'</p></section>';return;}
  const expired=d.restorationAt&&Date.now()>=Date.parse(d.restorationAt);
  const title=d.stale?'Останнє відоме повідомлення ДТЕК':d.outage?'Відключення за адресою':'Адресні повідомлення ДТЕК';
  box.innerHTML='<section class="address-card"><h2>'+title+'</h2><p class="address-meta">Хмільна · Кучерова, 6</p>'+(d.outage?'<p><strong>'+esc(d.reason||'Відключення електроенергії')+'</strong></p>'+(d.startedAt?'<p>Початок: '+esc(d.startedAt)+'</p>':'')+(d.restorationTime?'<p>'+(expired?'Попередній прогноз':'Орієнтовне відновлення')+': <strong>до '+esc(d.restorationTime)+'</strong></p>':'<p>Час відновлення ДТЕК не вказав.</p>'):'<p>ДТЕК не вказує ремонтних робіт за цією адресою. Планові відключення дивись у графіку нижче.</p>')+(d.updatedAt?'<p class="address-meta">Оновлено ДТЕК: '+esc(d.updatedAt)+'</p>':'')+(d.provenance==='screenshot'?'<p class="address-meta">Дані з повідомлення ДТЕК'+(d.updatedAt?' від '+esc(d.updatedAt):'')+', внесені вручну: сайт ДТЕК блокує автоматичну перевірку.</p>':d.stale?'<p class="address-meta">Повторна перевірка не вдалася. Дані збережено: '+esc(new Date(d.lastConfirmedAt||d.checkedAt).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv'}))+'</p>':'')+(expired?'<p>Попередній час уже минув. Відновлення електропостачання не підтверджено.</p>':'')+(d.outage?'<p class="address-meta">Відключення може тривати поза графіком. Час відновлення орієнтовний.</p>':'')+'<p class="address-meta">'+link+'</p></section>';
 }catch{box.innerHTML='<section class="address-card"><h2>Повідомлення за адресою</h2><p>Не вдалося перевірити адресу. <a href="https://www.dtek-krem.com.ua/ua/shutdowns" target="_blank" rel="noopener">Відкрити ДТЕК</a></p></section>';}
}

async function refreshNotices(){
 const box=$('#notices');
 try{const r=await fetch('/api/notices',{cache:'no-store'});if(!r.ok)throw Error();const d=await r.json();if(!d.available)throw Error();
 lastNotices=d.messages;if(lastSchedule)render(lastSchedule);
 if(!d.messages.length){box.innerHTML='<p class="notice-empty">Адресний статус аварій не підтверджений. <a href="https://t.me/s/dtek_ua" target="_blank" rel="noopener">Повідомлення ДТЕК ↗</a></p>';return;}
 const wasOpen=box.querySelector('details')?.open;
 box.innerHTML='<details'+(wasOpen?' open':'')+'><summary>Оперативні повідомлення ДТЕК</summary>'+d.messages.map(m=>{const stamp=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}).format(new Date(m.publishedAt));return '<article class="notice-item"><div class="notice-meta">'+esc(m.area)+' · '+esc(stamp)+'</div><h3>'+esc(m.title)+'</h3>'+(m.reason?'<p>'+esc(m.reason)+'</p>':'')+'<p>'+esc(m.restorationNote)+'</p><p><a href="'+esc(m.url)+'" target="_blank" rel="noopener">Офіційне повідомлення ↗</a></p></article>'}).join('')+'<p class="notice-disclaimer">Повідомлення за останні 3 доби. Вони не підтверджують поточну аварію за конкретною адресою.</p></details>';
 }catch(e){box.innerHTML='<p class="notice-empty">Не вдалося перевірити аварійні повідомлення. <a href="https://t.me/s/dtek_ua" target="_blank" rel="noopener">Відкрити ДТЕК ↗</a></p>';}
}

async function refresh(){const b=$('#refresh');if(b.disabled)return;b.disabled=true;try{const r=await fetch('/api/schedule',{cache:'no-store',signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error();const data=await r.json();if(!Array.isArray(data.days)||data.days.length!==2||data.days.some((d,i)=>d.date!==currentDates()[i]))throw Error();render(keepLastSchedule(data))}catch(e){render(keepLastSchedule({checkedAt:new Date().toISOString(),days:currentDates().map(date=>({date,available:false,reason:'Не вдалося оновити графік. Повторимо перевірку автоматично.'}))}))}finally{b.disabled=false}}
function refreshAll(){refreshAddress();refresh();refreshNotices();refreshWeather()}$('#refresh').onclick=refreshAll;refreshAll();setInterval(refreshAll,300000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAll()});
</script></body></html>`;
export default {async fetch(request){
 const url=new URL(request.url);
 if(url.pathname==='/api/address-status')return Response.json(await getAddressStatus({cache:globalThis.caches?.default,origin:url.origin}),{headers:{'Cache-Control':'no-store'}});
 if(url.pathname==='/api/weather')return Response.json(await getWeather({cache:globalThis.caches?.default,origin:url.origin}),{headers:{'Cache-Control':'no-store'}});
 if(url.pathname==='/api/notices')return Response.json(await getNotices(),{headers:{'Cache-Control':'no-store'}});
 if(url.pathname==='/api/schedule')return Response.json(await scheduleService(globalThis.caches?.default?{cache:globalThis.caches.default,origin:url.origin}:{cache:localCache,origin:'https://svitlo.internal'}),{headers:{'Cache-Control':'no-store'}});
 if(url.pathname==='/'||url.pathname==='/index.html')return new Response(HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'}});
 return new Response('Not found',{status:404});
}};
