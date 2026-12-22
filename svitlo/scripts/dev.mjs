import { createServer } from 'node:http';
import worker from '../worker/index.js';
const portFlag=process.argv.indexOf('--port');
const port=Number(portFlag>=0?process.argv[portFlag+1]:process.env.PORT||3000);
createServer(async(req,res)=>{
 try{
  const url=new URL('http://'+(req.headers.host||'localhost')+req.url);
  if(url.pathname==='/__qa/no-weather'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"available":false}');return;}
  if(url.pathname==='/__qa/fallback'){
   const page=await worker.fetch(new Request(url.origin+'/'));
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
   res.end((await page.text()).replace("fetch('/api/weather'","fetch('/__qa/no-weather'"));return;
  }
  if(url.pathname==='/__qa'){
   const width=Math.max(280,Math.min(620,Number(url.searchParams.get('width'))||390));
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
   const src=url.searchParams.has('fallback')?'/__qa/fallback':'/';
   res.end('<!doctype html><body style="margin:0;background:#e5e9e0"><iframe title="Мобільний вигляд" src="'+src+'" style="display:block;margin:24px auto;width:'+width+'px;height:860px;border:0;box-shadow:0 4px 30px #0001"></iframe>');return;
  }
  const result=await worker.fetch(new Request('http://'+(req.headers.host||'localhost')+req.url,{method:req.method}));
  res.writeHead(result.status,Object.fromEntries(result.headers));
  res.end(Buffer.from(await result.arrayBuffer()));
 }catch{res.writeHead(500);res.end('Preview error');}
}).listen(port,'0.0.0.0',()=>console.log('Preview listening on '+port));
// Keep the schedule warm so the first visitor does not wait for the sources.
const warm=()=>worker.fetch(new Request('http://localhost/api/schedule')).then(r=>r.arrayBuffer()).catch(()=>{});
warm();setInterval(warm,240000);
