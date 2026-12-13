// Cloudflare Pages static build. Dynamic operations use Pages Functions.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const {LocalStore} = require("./lib/store");
const W = require("./lib/wiki");
const config = require("./wiki.config.json");
const root = __dirname, out = path.join(root, "dist");
const origin = "";
const used = new Set();
function write(rel, body) {
  const target = path.resolve(out, rel);
  if (!target.startsWith(out + path.sep)) throw new Error("Unsafe output path: " + rel);
  if (used.has(target)) throw new Error("Duplicate generated path: " + rel);
  used.add(target);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, body);
}
function pagePath(title) {
  const url = W.urlOf(title);
  return decodeURIComponent(url.slice(1)) + ".html";
}
const esc = W.esc;
function redirect(url) {
  return '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=' + esc(url) + '"><a href="' + esc(url) + '">Continue</a>';
}
// No session cookies, tokens or credentials are baked into the static build.
function decorate(html) {
  const banner = '';
  const script = '<script src="/assets/cloudflare-preview.js" defer></script>';
  return html.replace("</body>", banner + script + "</body>");
}
async function main() {
  require("./cloudflare/prepare-backend")();
  await W.loadMarked();
  const snapshot = await new LocalStore({dir:root, canWrite:false}).getSnapshot();
  let track = null;
  const gz = snapshot.files.get("pages/data/track-map.json.gz");
  if (gz) {
    track = JSON.parse(zlib.gunzipSync(gz).toString("utf8"));
    const renames = snapshot.files.get("pages/data/line-renames.json");
    if (renames) W.applyLineRenames(track, JSON.parse(renames.toString("utf8")));
  }
  const dims = track && Array.isArray(track.dims) ? track.dims.filter(d=>d.stationsAndRoutes).map(d=>({index:d.index,data:d.stationsAndRoutes,accessible:d.accessible,tracks:d.tracks,trackLines:d.lines,freeTrack:d.freeTrack})) : [];
  if (!dims.length && config.mapDataUrl) throw new Error("No local map snapshot; remote map fallback must be implemented before exporting.");
  const wiki = W.createWiki({files:snapshot.files,dims,user:false,canEdit:true});
  if (!wiki.find(config.mainPage)) throw new Error("Main page missing");
  fs.rmSync(out,{recursive:true,force:true});
  fs.mkdirSync(out,{recursive:true});
  fs.cpSync(path.join(root,"assets"),path.join(out,"assets"),{recursive:true});
  for (const [rel,buf] of snapshot.files) {
    if (/^pages\/images\/[A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp|svg)$/i.test(rel)) write(rel.slice(6),buf);
  }
  const emitted = new Set();
  function emit(title, html) {
    const file = pagePath(title);
    if (emitted.has(file)) return;
    emitted.add(file);
    write(file, decorate(html));
  }
  for (const page of wiki.pages.values()) {
    if (/^Special:/i.test(page.title)) continue;
    if (/^Category:/i.test(page.title)) {
      emit(page.title,wiki.categoryPage(page.title.slice(9)));
      continue;
    }
    const dest = page.meta && page.meta.redirect && wiki.find(String(page.meta.redirect));
    emit(page.title,dest && dest !== page ? redirect(wiki.urlOf(dest.title)) : wiki.viewPage(page.title));
  }
  for (const name of wiki.categories.keys()) emit("Category:"+name,wiki.categoryPage(name));
  const L = (title,body) => wiki.layout({title,kind:"special",body});
  emit("Special:AllPages",L("All pages",'<ul class="columns">'+wiki.searchIndex().map(p=>'<li><a href="'+esc(p.u)+'">'+esc(p.t)+'</a></li>').join("")+"</ul>"));
  emit("Special:Categories",L("Categories",'<ul class="columns">'+[...wiki.categories.keys()].sort().map(c=>'<li><a href="'+esc(wiki.urlOf("Category:"+c))+'">'+esc(c)+'</a></li>').join("")+"</ul>"));
  emit("Special:Search",L("Search results",'<div id="search-results"><p>Loading…</p></div>'));
  emit("Special:Random",L("Random page",'<p id="random-msg">Taking you to a random page…</p>'));
  for (const title of ["UserLogin","UserLogout","RecentChanges","CreatePage","Upload"]) {
    emit("Special:"+title, L(title, '<p>Loading wiki tools…</p>'));
  }
  write("index.html",decorate(wiki.viewPage(config.mainPage)));
  write("wiki/index.html",decorate(wiki.viewPage(config.mainPage)));
  write("map.html",decorate(wiki.trackMapPage()));
  write("system-map.html",fs.readFileSync(path.join(root,"assets/system-map/index.html")));
  write("search-index.json",JSON.stringify(wiki.searchIndex()));
  if (track) {
    write("track-map.json",JSON.stringify(track));
    const sim = require("./lib/simulate");
    const dd = (track.dims || []).filter(d=>d.stationsAndRoutes);
    const wrap = data=>JSON.stringify({code:200,currentTime:Date.now(),text:"OK",version:1,data});
    write("map-data/updated.json",JSON.stringify({generated:track.generated||null,timetable:dd.some(d=>sim.model(d).hasTimetable)}));
    for(const d of dd){
      write("map-data/stations-and-routes-"+d.index+".json",wrap(d.stationsAndRoutes));
      write("map-data/timetable-"+d.index+".json",wrap(d.timetable||null));
      write("map-data/accessible-"+d.index+".json",wrap(d.accessible||[]));
    }
  }
  write("_routes.json",JSON.stringify({version:1,include:["/api/wiki","/api/wiki/","/system-map/api/*"],exclude:[]}));
  write("404.html",decorate(L("Page not found",'<p>This page is not in the static snapshot. <a href="/">Main page</a>.</p>').replace("<body ", "<body data-static-missing=\"1\" ")));
  write("assets/cloudflare-preview.js","\"use strict\";\n(function(){\n  function target(u,missing=false){\n    if(u.origin!==location.origin||!u.pathname.startsWith(\"/wiki/\"))return null;\n    let title;try{title=decodeURIComponent(u.pathname.slice(6));}catch{return null;}\n    const special=/^Special:(?:UserLogin|UserLogout|RecentChanges|CreatePage|Upload)$/i.test(title);\n    if(!missing&&!special&&![\"action\",\"oldid\",\"diff\",\"redirect\",\"fresh\",\"saved\"].some(k=>u.searchParams.has(k)))return null;\n    const q=new URLSearchParams(u.search);q.set(\"title\",title);return \"/api/wiki?\"+q.toString()+u.hash;\n  }\n  const here=new URL(location.href);\n  const destination=target(here,!!document.body?.dataset.staticMissing);\n  if(destination){location.replace(destination);return;}\n  function rewrite(a){if(!a)return;try{const t=target(new URL(a.href,location.href));if(t)a.href=t;}catch{}}\n  for(const a of document.querySelectorAll(\"a[href]\"))rewrite(a);\n  document.addEventListener(\"click\",e=>rewrite(e.target.closest?.(\"a[href]\")),true);\n})();");
  write("_headers", "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/assets/*\n  Cache-Control: public, max-age=3600\n/images/*\n  Cache-Control: public, max-age=3600\n");
  let count=0;
  function check(dir) {
    for(const e of fs.readdirSync(dir,{withFileTypes:true})) {
      const f=path.join(dir,e.name);
      if(e.isDirectory()) check(f);
      else {
        count++;
        if(fs.statSync(f).size > 25*1024*1024) throw new Error("Cloudflare Pages 25 MiB asset limit exceeded: "+path.relative(out,f));
      }
    }
  }
  check(out);
  if(count>20000) throw new Error("Cloudflare Pages Free file limit exceeded: "+count);
  console.log("Cloudflare preview: "+emitted.size+" wiki pages, "+count+" files, "+dims.length+" map dimensions");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
