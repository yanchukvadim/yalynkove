import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getAddressStatus,parseAddressStatus,ADDRESS_REPORT} from '../worker/index.js';
const now=Date.parse('2026-12-09T02:00:00+02:00');
const payload={result:true,data:{6:{sub_type_reason:['GPV4.2'],sub_type:'Аварійні ремонтні роботи',start_date:'20:16 08.12.2026',end_date:'04:00 09.12.2026'}}};
test('reads only matching house and queue, rejects malformed responses',()=>{
 assert.equal(parseAddressStatus(payload).reason,'Аварійні ремонтні роботи');
 for(const p of [{}, {result:true,data:{}}, {result:true,data:{6:{sub_type_reason:['GPV1.1'],sub_type:'Аварія'}}}])assert.throws(()=>parseAddressStatus(p));
});
test('blocked source labels screenshot, expires it after six hours',async()=>{
 const fetcher=async()=>new Response('<script src="/_Incapsula_Resource"></script>');
 const reported=Date.parse(ADDRESS_REPORT.reportedAt);
 const result=await getAddressStatus({fetcher,now:reported+3600000});assert.equal(result.provenance,'screenshot');assert.equal(result.stale,true);assert.equal(result.restorationAt,ADDRESS_REPORT.restorationAt);
 assert.equal((await getAddressStatus({fetcher,now:reported+7*3600000})).available,false);
});
test('official response supersedes screenshot, including no repairs',async()=>{
 let calls=0;
 const fetcher=async(url,options)=>{
  if(++calls===1)return new Response('<meta name="ajaxUrl" content="/ua/ajax"><meta name="csrf-token" content="test">');
  assert.equal(options.body.get('data[0][value]'),'с. Хмільна');assert.equal(options.body.get('data[1][value]'),'вул. Кучерова');assert.equal(options.headers['X-CSRF-Token'],'test');
  return Response.json({result:true,data:{6:{sub_type_reason:['GPV4.2'],sub_type:''}}});
 };
 const d=await getAddressStatus({fetcher,now});assert.equal(d.provenance,'live');assert.equal(d.outage,false);assert.equal(d.stale,false);
});
test('never accepts AJAX endpoint on another origin',async()=>{
 let count=0;const d=await getAddressStatus({now,fetcher:async()=>{count++;return new Response('<meta name="ajaxUrl" content="https://other.example/ajax">');}});assert.equal(count,1);assert.equal(d.checkFailed,true);
});
