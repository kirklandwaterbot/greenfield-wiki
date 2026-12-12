// Pages Functions adapter: all ordinary assets bypass this handler.
import {env as runtimeEnv} from "cloudflare:workers";
import {Buffer} from "node:buffer";
import backend from "../cloudflare/generated/wiki.mjs";
const noStore={"Cache-Control":"private, no-store"};
const json=(data,status=200)=>Response.json(data,{status,headers:noStore});
const state=()=>runtimeEnv.LIVE_STATE.get(runtimeEnv.LIVE_STATE.idFromName("transitica"));
backend.configureLiveCache({
  async get(key){const r=await state().fetch("https://live.internal/"+key);if(!r.ok)throw Error("Live state read failed");return r.json();},
  async set(key,value){const r=await state().fetch("https://live.internal/"+key,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});if(!r.ok)throw Error("Live state write failed");}
});
async function bodyBytes(request,limit=5*1024*1024){
  const reader=request.body?.getReader();if(!reader)return Buffer.alloc(0);
  let total=0;const chunks=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){await reader.cancel();throw new Error("Request too large");}chunks.push(Buffer.from(value));}}
  finally{reader.releaseLock();}
  return Buffer.concat(chunks,total);
}
export async function onRequest(context){
  const {request,env}=context;const url=new URL(request.url);
  const q=Object.fromEntries(url.searchParams);
  if(url.pathname.startsWith("/system-map/api/")){q.special="mtrmap";q.name=decodeURIComponent(url.pathname.slice("/system-map/api/".length));}
  else if(url.pathname!=="/api/wiki"&&url.pathname!=="/api/wiki/")return context.next();
  if(!["GET","HEAD","POST"].includes(request.method))return json({error:"Method not allowed"},405);
  if(q.health==="1"&&request.method==="GET")return json({ok:true,githubConfigured:!!env.GITHUB_TOKEN,editingConfigured:!!(env.GITHUB_TOKEN&&env.WIKI_PASSWORD),liveStateConfigured:!!env.LIVE_STATE});
  // Only the signed game upload endpoints and map POSTs may omit browser Origin.
  if(request.method==="POST"&&!["trackmap","live"].includes(q.upload)&&q.special!=="mtrmap"&&request.headers.get("Origin")!==url.origin)return json({error:"Invalid request origin"},403);
  if(q.special==="mtrmap"&&q.name!=="live"){
    // Map read-only requests use the published snapshot, not a GitHub tarball.
    if(request.method==="GET"&&["updated","stations-and-routes","timetable","accessible"].includes(q.name)){
      const index=Number(q.dimension)||0;
      const file=q.name==="updated"?"updated":q.name+"-"+index;
      const a=await env.ASSETS.fetch(new Request(new URL("/map-data/"+file+".json",url),{method:"GET"}));
      if(a.ok)return a;
    }
  }
  if(q.special==="mtrmap"&&q.name!=="live"&&q.sim!=="1"){
    const empty={clients:{clients:[]},arrivals:{currentTime:Date.now(),arrivals:[]},departures:{departures:[],cachedResponseTime:Date.now()},directions:{connections:[]}};
    if(Object.prototype.hasOwnProperty.call(empty,q.name))return json({code:200,currentTime:Date.now(),text:"OK",version:1,data:empty[q.name]});
  }
  const live=q.special==="mtrmap"&&q.name==="live"||q.upload==="live";
  if(!env.GITHUB_TOKEN&&!live)return json({error:"Wiki backend requires the GitHub secret. Static articles remain available."},503);
  if(live&&!env.LIVE_STATE)return json({error:"Live train state not configured"},503);
  let bytes;
  try{bytes=request.method==="POST"?await bodyBytes(request):Buffer.alloc(0);}catch{return json({error:"Request too large"},413);}
  const req={method:request.method==="HEAD"?"GET":request.method,url:url.pathname+url.search,query:q,headers:Object.fromEntries(request.headers),async *[Symbol.asyncIterator](){if(bytes.length)yield bytes;}};
  let output;const headers=new Headers();
  const res={statusCode:200,setHeader(k,v){headers.set(k,String(v));},end(body){output=body;}};
  try{
    await backend(req,res);
    // Never cache a user session, edit response, or private backend response.
    headers.set("Cache-Control","private, no-store");
    if(typeof output==="string"&&headers.get("Content-Type")?.includes("text/html")){
      output=output.replace("</body>",'<script src="/assets/cloudflare-preview.js" defer></script></body>');
    }
    if(res.statusCode>=500)return json({error:"Wiki backend request failed"},res.statusCode);
    if(request.method==="HEAD"||[204,304].includes(res.statusCode))output=null;
    const opts={status:res.statusCode,headers};
    if(headers.get("Content-Encoding")==="gzip")opts.encodeBody="manual";
    return new Response(output??null,opts);
  }catch(e){console.error("Wiki backend failure",e?.name);return json({error:"Wiki backend request failed"},500);}
}
