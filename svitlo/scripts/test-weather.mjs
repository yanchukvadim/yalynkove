import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getWeather,parseWeather} from '../worker/index.js';
const now=Date.parse('2026-11-15T15:00:00Z');
const payload={current:{time:now/1000,temperature_2m:4.6,weather_code:61,is_day:0}};
test('preserves current local temperature, conditions and night state',()=>{
 const result=parseWeather(payload,now);
 assert.equal(result.temperature,4.6);assert.equal(result.code,61);assert.equal(result.isDay,false);assert.equal(result.location,'Хмільна');
});
test('rejects old observations, invalid codes and missing numeric values',()=>{
 for(const change of [{time:(now-91*60000)/1000},{time:(now+6*60000)/1000},{temperature_2m:null},{weather_code:111},{is_day:null}])assert.throws(()=>parseWeather({current:{...payload.current,...change}},now));
});
test('upstream failures never turn into made-up sunny weather',async()=>{
 for(const fetcher of [async()=>{throw Error('offline')},async()=>new Response('unavailable',{status:503}),async()=>Response.json({current:{}})])assert.deepEqual(await getWeather({fetcher,now}),{available:false});
});
test('fresh weather cache avoids upstream requests and expires after ten minutes',async()=>{
 let fetches=0,saved;
 const cache={match:async()=>saved?Response.json(saved):undefined,put:async(_,response)=>{saved=await response.json()}};
 const fetcher=async()=>{fetches++;return Response.json(payload)};
 await getWeather({fetcher,now,cache});await getWeather({fetcher,now:now+9*60000,cache});assert.equal(fetches,1);
 await getWeather({fetcher,now:now+11*60000,cache});assert.equal(fetches,2);
});
