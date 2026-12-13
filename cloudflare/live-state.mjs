// SQLite Durable Object for live train state. Only callable through the Pages binding.
export class LiveState {
  constructor(ctx) { this.ctx=ctx; }
  async fetch(request) {
    const key=new URL(request.url).pathname.slice(1);
    if (!["gf-live-trains","gf-live-watched"].includes(key)) return new Response("Not found",{status:404});
    if (request.method==="GET") {
      const v=await this.ctx.storage.get(key);
      return Response.json(v && v.expires>Date.now()?v.value:null);
    }
    if(request.method!=="PUT") return new Response("Method not allowed",{status:405});
    const item=await request.json();
    const ttl=key==="gf-live-trains"?60:300;
    await this.ctx.storage.transaction(async txn=>{
      const current=await txn.get(key);
      if(key==="gf-live-trains" && current && current.expires>Date.now() && Number(current.value.time)>=Number(item.time)) return;
      await txn.put(key,{value:item,expires:Date.now()+ttl*1000});
    });
    return Response.json({ok:true});
  }
}
export default {fetch(){return new Response("Private service",{status:404});}};
