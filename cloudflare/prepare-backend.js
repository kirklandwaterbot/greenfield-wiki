// Convert legacy CommonJS server modules into ESM for the Pages Functions bundler.
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const base=path.resolve(__dirname,".."), out=path.join(__dirname,"generated");
function read(p){return fs.readFileSync(path.join(base,p),"utf8");}
function replace(s,a,b){if(!s.includes(a))throw Error("Cloudflare backend source changed: "+a);return s.replace(a,b);}
function prepare(){
 fs.mkdirSync(out,{recursive:true});
 let store=read("lib/store.js");
 for(const name of ["fs","path","zlib"])store=replace(store,'const '+name+' = require("node:'+name+'");','import '+name+' from "node:'+name+'";');
 store='import crypto from "node:crypto";\nimport {Buffer} from "node:buffer";\n'+store.replaceAll('require("node:crypto")','crypto');
 store=replace(store,"module.exports = {GitHubStore, LocalStore, untar};","export {GitHubStore, LocalStore, untar};");
 fs.writeFileSync(path.join(out,"store.mjs"),store);
 let wiki=read("api/wiki.js");
 for(const name of ["crypto","path","zlib"])wiki=replace(wiki,'const '+name+' = require("node:'+name+'");','import '+name+' from "node:'+name+'";');
 for(const [name,src] of [["simulate","simulate"],["W","wiki"]])wiki=replace(wiki,'const '+name+' = require("../lib/'+src+'");','import '+name+' from "../../lib/'+src+'.js";');
 wiki=replace(wiki,'const {GitHubStore, LocalStore} = require("../lib/store");','import {GitHubStore,LocalStore} from "./store.mjs";');
 wiki=replace(wiki,'const {diffTable} = require("../lib/diff");','import diff from "../../lib/diff.js"; const {diffTable}=diff;');
 wiki=replace(wiki,'const config = require("../wiki.config.json");','import config from "../../wiki.config.json";');
 wiki=replace(wiki,"module.exports = async (req, res) => {","const handler = async (req, res) => {");
 wiki=replace(wiki,"module.exports.configureLiveCache","handler.configureLiveCache");
 wiki='import process from "node:process";\nimport {Buffer} from "node:buffer";\nconst __dirname="/bundle";\n'+wiki+'\nexport default handler;\n';
 if(/\brequire\(|module\.exports/.test(wiki+store))throw Error("Unconverted CommonJS import in Pages backend");
 fs.writeFileSync(path.join(out,"wiki.mjs"),wiki);
}
module.exports=prepare;
