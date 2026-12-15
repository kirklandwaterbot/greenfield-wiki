// Transitica Wiki: every page request and every edit goes through here.
"use strict";
const simulate = require("../lib/simulate");
const crypto = require("node:crypto");
const path = require("node:path");
const zlib = require("node:zlib");
const {GitHubStore, LocalStore} = require("../lib/store");
const W = require("../lib/wiki");
const {diffTable} = require("../lib/diff");
// Cloudflare Pages supplies the live cache binding via configureLiveCache.
const config = require("../wiki.config.json");

const REPO = process.env.WIKI_REPO || config.repo;
const BRANCH = process.env.WIKI_BRANCH || config.branch || "main";
const TOKEN = process.env.GITHUB_TOKEN || "";
const PASSWORD = process.env.WIKI_PASSWORD || "";
const MAP_DATA_URL = (process.env.MAP_DATA_URL || config.mapDataUrl || "").replace(/\/+$/, "");
const LOCAL_DIR = process.env.WIKI_LOCAL_DIR || "";
const MAP_TTL_MS = 5 * 60 * 1000;
// Logins never expire: the cookie says "forever" and is renewed on every page visit. (Browsers cap a single
// cookie at about 400 days, so renewing keeps it alive as long as you visit at least once a year.)
// Changing WIKI_PASSWORD in Vercel logs every browser out.
const COOKIE_MAX_AGE = 400 * 86400;

const store = LOCAL_DIR ? new LocalStore({dir: LOCAL_DIR, canWrite: true})
	: TOKEN ? new GitHubStore({repo: REPO, branch: BRANCH, token: TOKEN})
		: new LocalStore({dir: path.join(__dirname, ".."), canWrite: false});
const CAN_EDIT = store.canWrite && !!PASSWORD;

// ======================= caches =======================
// The railway data comes from the game itself: every time the world closes, the Greenfield mod uploads the track
// layout + MTR's stations-and-routes data (signed), and it's stored in the repo as pages/data/track-map.json.gz.
const TRACK_FILE = "pages/data/track-map.json.gz";
const TRACK_MAX_BYTES = 4 * 1024 * 1024;
let trackCache = {sha: null, gz: null, data: null};
function getTrackData(snapshot) {
	const gz = snapshot.files.get(TRACK_FILE);
	if (!gz) return {gz: null, data: null, served: null};
	const renames = snapshot.files.get("pages/data/line-renames.json");
	if (trackCache.gz !== gz || trackCache.renames !== renames) {
		let data = null;
		try {
			data = JSON.parse(zlib.gunzipSync(gz).toString("utf8"));
		} catch (e) {
			console.error("track map data unreadable", e);
		}
		try {
			if (data && renames) W.applyLineRenames(data, JSON.parse(renames.toString("utf8")));
		} catch (e) {
			console.error("line renames unreadable", e);
		}
		// what the track map page downloads: the uploaded file, or the same data with the renames applied
		let served = gz;
		if (data && renames) {
			try {
				served = zlib.gzipSync(JSON.stringify(data));
			} catch (e) {
				served = gz;
			}
		}
		trackCache = {gz, renames, data, served};
	}
	return trackCache;
}

// ======================= system map (MTR's own viewer, assets/system-map) =======================
// The viewer asks /system-map/api/<name>?dimension=N. Stations and routes come from the game's last upload (the same
// one as the track map), so the map is there even when the world is closed. Arrivals, departures and directions are
// simulated from the uploaded timetable when the page's Simulate button is on (sim=1); players are never shown.
async function systemMapApi(req, res) {
	const snapshot = await store.getSnapshot();
	const {data} = getTrackData(snapshot);
	const name = String(req.query.name || "");
	const now = Date.now();
	const dims = data && Array.isArray(data.dims) ? data.dims.filter(d => d.stationsAndRoutes) : [];
	const index = Number(req.query.dimension) || 0;
	const dim = dims.find(d => d.index === index) || dims[0];
	if (name === "updated") {
		return sendJson(res, 200, {generated: data && data.generated || null, timetable: dims.some(d => simulate.model(d).hasTimetable)});
	}
	const wrap = body => ({code: 200, currentTime: now, text: "OK", version: 1, data: body});
	// "Simulate" (button on the page): arrivals, departures and directions worked out from the uploaded timetable
	const sim = req.query.sim === "1" && dim && simulate.model(dim).hasTimetable;
	const body = req.method === "POST" ? await readText(req) : {};
	switch (name) {
		case "stations-and-routes":
			if (!dim) return sendJson(res, 404, {code: 404, currentTime: now, text: "No map yet. Close the world in Minecraft to publish it.", data: null});
			return sendJson(res, 200, wrap(dim.stationsAndRoutes), {"Cache-Control": "public, max-age=30"});
		case "arrivals":
			return sendJson(res, 200, wrap(sim ? simulate.arrivals(dim, body, now) : {currentTime: now, arrivals: []}));
		case "departures":
			return sendJson(res, 200, wrap(sim ? simulate.departures(dim, now) : {departures: [], cachedResponseTime: now}));
		case "clients":
			return sendJson(res, 200, wrap({clients: []}));
		case "timetable":
			// for the moving train bullets, worked out in the browser (assets/system-map/gf-sim-trains.js)
			return sendJson(res, 200, wrap(dim && dim.timetable || null), {"Cache-Control": "public, max-age=60"});
		case "accessible":
			// stations with a lift (step-free), shown with a wheelchair badge
			return sendJson(res, 200, wrap(dim && Array.isArray(dim.accessible) ? dim.accessible : []), {"Cache-Control": "public, max-age=60"});
		case "directions":
			return sendJson(res, 200, wrap(sim ? simulate.directions(dim, body, now) : {connections: []}));
		default:
			return sendJson(res, 404, {code: 404, currentTime: now, text: "Unknown request", data: null});
	}
}

// ======================= station list for the station tracker sheet =======================
// Every station in the game's last upload, one row each: the Google Sheets tracker polls this and syncs itself
// whenever "generated" changes (that is, every time the world closes). lift = a lift was found inside the station
// area (null when the upload has no lift data, so the sheet leaves accessibility alone).
async function stationsApi(req, res, user) {
	const {wiki, snapshot} = await getWiki({user});
	const {data} = getTrackData(snapshot);
	const generated = data && Number(data.generated) || null;
	const meta = (data && data.stationMeta && typeof data.stationMeta === "object") ? data.stationMeta : {};
	const metaHash = crypto.createHash("sha1").update(JSON.stringify(meta)).digest("hex").slice(0, 8);
	const etag = `"stations-${generated}-${wiki.net.stations.size}-${metaHash}"`;
	if (req.headers["if-none-match"] === etag) {
		res.statusCode = 304;
		return res.end();
	}
	const acc = new Map();
	for (const d of (data && Array.isArray(data.dims) ? data.dims : [])) {
		if (Array.isArray(d.accessible)) acc.set(d.index, new Set(d.accessible.map(id => String(id).toUpperCase())));
	}
	const stations = [...wiki.net.stations.values()].map(st => {
		const id = String(st.id).toUpperCase();
		const lifts = acc.get(st.dim);
		const m = meta[id] || {};
		return {
			id,
			dimension: st.dimName,
			name: W.mainTitle(st.name),
			other: W.otherNames(st.name).join(" / "),
			lines: [...st.lines].map(k => wiki.net.lines.get(k).page.title.replace(/ line/g, "")).sort().join(", "),
			x: st.x, y: st.y, z: st.z,
			lift: lifts ? lifts.has(id) : null,
			lastWorkedOn: typeof m.lastWorkedOn === "string" ? m.lastWorkedOn : "",
			note: typeof m.note === "string" ? m.note : "",
			wiki: wiki.urlOf(st.page.title),
		};
	});
	return sendJson(res, 200, {generated, stations}, {"Cache-Control": "public, max-age=0, must-revalidate", "ETag": etag});
}

/** A JSON body sent as text (the system map posts its requests that way). */
async function readText(req) {
	try {
		if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
		if (typeof req.body === "string") return JSON.parse(req.body || "{}");
		if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString("utf8") || "{}");
		const chunks = [];
		for await (const c of req) chunks.push(c);
		return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
	} catch (e) {
		return {};
	}
}

let mapCache = {at: 0, dims: [], key: "none"};
async function getMapData(snapshot) {
	const track = getTrackData(snapshot);
	if (track.data && Array.isArray(track.data.dims) && track.data.dims.some(d => d.stationsAndRoutes)) {
		const gameKey = "game:" + track.data.hash + (track.renames ? ":" + crypto.createHash("sha1").update(track.renames).digest("hex") : "");
		if (mapCache.key !== gameKey) {
			mapCache = {at: Date.now(), key: gameKey, dims: track.data.dims.filter(d => d.stationsAndRoutes).map(d => ({index: d.index, data: d.stationsAndRoutes, accessible: d.accessible, tracks: d.tracks, trackLines: d.lines, freeTrack: d.freeTrack}))};
		}
		return mapCache;
	}
	if (!MAP_DATA_URL) return mapCache;
	if (Date.now() - mapCache.at < MAP_TTL_MS) return mapCache;
	const dims = [];
	try {
		for (let d = 0; d < 8; d++) {
			const res = await fetch(`${MAP_DATA_URL}/stations-and-routes-${d}.json`, {signal: AbortSignal.timeout(5000)});
			if (!res.ok) break;
			const json = await res.json();
			if (!json || !(json.data || json.stations)) break;
			dims.push({index: d, data: json.data || json});
		}
	} catch (e) {
		// keep whatever we had before if the map site is unreachable
		if (mapCache.dims.length) {
			mapCache.at = Date.now();
			return mapCache;
		}
	}
	mapCache = {at: Date.now(), dims, key: crypto.createHash("sha1").update(JSON.stringify(dims.map(d => [d.data.stations && d.data.stations.length, d.data.routes && d.data.routes.length, JSON.stringify(d.data).length]))).digest("hex")};
	return mapCache;
}

let wikiCache = {key: null, wiki: null, snapshot: null};
async function getWiki({fresh = false, user = false} = {}) {
	const snapshot = await store.getSnapshot(fresh);
	const map = await getMapData(snapshot);
	const key = `${snapshot.sha}|${map.key}|${user ? 1 : 0}|${CAN_EDIT}`;
	if (wikiCache.key !== key || snapshot.sha === "local") {
		wikiCache = {key, wiki: W.createWiki({files: snapshot.files, dims: map.dims, user, canEdit: CAN_EDIT}), snapshot};
	}
	return wikiCache;
}

// ======================= sessions =======================
const secret = () => crypto.createHash("sha256").update(`gfw|${PASSWORD}|${TOKEN}|${REPO}`).digest();
const sign = v => crypto.createHmac("sha256", secret()).update(v).digest("base64url");
function makeSession() {
	return `forever.${sign("forever")}`;
}
const sessionCookie = () => `gfw=${makeSession()}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
function isLoggedIn(req) {
	if (!CAN_EDIT) return false;
	const cookie = String(req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith("gfw="));
	if (!cookie) return false;
	const [exp, sig] = cookie.slice(4).split(".");
	if (!exp || !sig || (exp !== "forever" && !(Number(exp) > Date.now()))) return false;
	const expected = sign(exp);
	return expected.length === sig.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}
function checkPassword(given) {
	const a = crypto.createHash("sha256").update(String(given || "")).digest();
	const b = crypto.createHash("sha256").update(PASSWORD).digest();
	return PASSWORD && crypto.timingSafeEqual(a, b);
}

// ======================= helpers =======================
const esc = W.esc;
function send(res, status, html, headers = {}) {
	res.statusCode = status;
	res.setHeader("Content-Type", "text/html; charset=utf-8");
	res.setHeader("Cache-Control", "no-store");
	for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
	res.end(html);
}
function sendJson(res, status, obj, headers = {}) {
	res.statusCode = status;
	res.setHeader("Content-Type", "application/json; charset=utf-8");
	res.setHeader("Cache-Control", "no-store");
	for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
	res.end(JSON.stringify(obj));
}
function titleFromQuery(q) {
	let t = q.title;
	if (Array.isArray(t)) t = t.join("/");
	t = String(t || "").replace(/^\/+/, "");
	try {
		t = decodeURIComponent(t);
	} catch (e) { /* already decoded */ }
	return W.cleanTitle(t) || config.mainPage;
}
function commitMessage(title, summary, minor, created) {
	const s = String(summary || "").replace(/\s+/g, " ").trim().slice(0, 300);
	return `${title}: ${s || (created ? "Created page" : "Edited")}${minor ? " (minor edit)" : ""}\n\nWiki-Edit: ${title}`;
}
function parseCommitMessage(message) {
	const msg = String(message);
	const first = msg.split("\n")[0];
	const trailer = msg.match(/^Wiki-Edit: (.+)$/m);
	if (!trailer) return {title: null, summary: first};
	const summary = first.startsWith(trailer[1] + ": ") ? first.slice(trailer[1].length + 2) : first;
	return {title: trailer[1].trim(), summary};
}
const sourceFor = (wiki, title) => {
	const page = wiki.find(title);
	if (page && page.file) return {page, rel: page.file, kind: page.kind};
	if (page) return {page, rel: null, kind: page.kind};
	return {page: null, rel: W.pathFromTitle(title), kind: "missing"};
};
const MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml"};

// ======================= GET handlers =======================
async function viewArticle(req, res, title, user) {
	const fresh = "fresh" in req.query;
	const {wiki} = await getWiki({fresh, user});
	const ns = title.match(/^(Special|Category):(.*)$/i);
	if (ns && ns[1].toLowerCase() === "special") return special(req, res, wiki, ns[2], user);
	if (ns && ns[1].toLowerCase() === "category") return send(res, 200, wiki.categoryPage(ns[2]));

	const page = wiki.find(title);
	if (!page) return send(res, 404, wiki.missingPage(title));
	if (W.slugOf(page.title) !== W.slugOf(title) && W.slugOf(page.title).toLowerCase() === W.slugOf(title).toLowerCase()) {
		res.statusCode = 302;
		res.setHeader("Location", wiki.urlOf(page.title));
		return res.end();
	}
	const redirectTo = page.meta && page.meta.redirect;
	if (redirectTo && req.query.redirect !== "no" && !req.query.oldid) {
		const dest = wiki.find(String(redirectTo));
		if (dest && dest !== page) {
			res.statusCode = 302;
			res.setHeader("Location", wiki.urlOf(dest.title));
			return res.end();
		}
	}
	if (req.query.oldid && page.file) {
		const old = await store.getFile(page.file, String(req.query.oldid));
		if (!old) return send(res, 404, wiki.layout({title: page.title, page, body: `<p>That revision of this page doesn't exist.</p>`}));
		const hist = await store.history(page.file, 100).catch(() => []);
		const entry = hist.find(h => h.sha === req.query.oldid);
		const notice = `<div class="mw-revision">This is an old revision of this page${entry ? `, as edited by <b>${esc(entry.author)}</b> at ${wiki.fmtDateTime(entry.date)}` : ""}. It may differ significantly from the <a href="${wiki.urlOf(page.title)}">current revision</a>.</div>`;
		const {html, categories} = wiki.articleHtml(page, {sourceOverride: old.text, sectionLinks: false});
		return send(res, 200, wiki.layout({title: page.title, page, body: html, categories, notice}));
	}
	return send(res, 200, wiki.viewPage(page.title, {notice: req.query.saved ? `<div class="mw-saved">Your edit was saved.</div>` : ""}));
}

async function editPage(req, res, title, user) {
	const {wiki} = await getWiki({fresh: true, user});
	if (/^Special:/i.test(title)) return send(res, 400, wiki.layout({title: "Error", kind: "special", body: "<p>Special pages can't be edited.</p>"}));
	const {page, rel, kind} = sourceFor(wiki, title);
	if (!rel) return send(res, 400, wiki.layout({title: page.title, page, body: `<p>This page is generated automatically and can't be edited.</p>`}));
	const displayTitle = page ? page.title : W.cleanTitle(title);
	const pageObj = page || {title: displayTitle, kind: "missing", url: wiki.urlOf(displayTitle)};

	if (!CAN_EDIT) {
		return send(res, 200, wiki.layout({title: `Editing ${displayTitle}`, page: pageObj, tab: "edit", body:
				`<div class="mw-warning"><p><b>Editing isn't switched on yet.</b> Add <code>GITHUB_TOKEN</code> and <code>WIKI_PASSWORD</code> in the Cloudflare Pages project's encrypted secrets, then redeploy. See <a href="${wiki.urlOf("Help:Setup")}">Help:Setup</a>.</p></div>`}));
	}
	if (!user) {
		return send(res, 200, wiki.layout({title: `Editing ${displayTitle}`, page: pageObj, tab: "edit", body:
				`<div class="mw-warning"><p>You need to <a href="${wiki.urlOf("Special:UserLogin", "returnto=" + encodeURIComponent(W.slugOf(displayTitle)) + "&returnaction=edit")}">log in</a> to edit this page.</p></div>`}));
	}

	const current = await store.getFile(rel);
	const section = req.query.section !== undefined ? parseInt(req.query.section, 10) : null;
	let textValue = current ? current.text : "";
	if (!current) {
		if (kind === "station" || kind === "line") textValue = `---\ncategories: []\n---\n\n## History\n\n`;
		else textValue = `'''${displayTitle}''' is `;
	}
	if (current && section !== null && !Number.isNaN(section)) {
		const s = W.getSection(current.text, section);
		if (s === null) return send(res, 400, wiki.layout({title: `Editing ${displayTitle}`, page: pageObj, tab: "edit", body: `<p>That section doesn't exist any more. <a href="${wiki.urlOf(displayTitle, "action=edit")}">Edit the whole page</a>.</p>`}));
		textValue = s;
	}
	const autoNote = kind === "station" || kind === "line"
		? `<div class="mw-editnotice">The infobox, ${kind === "station" ? "services table" : "route diagram"} and opening sentence of this page come from the railway map automatically. Text you write here appears below them.</div>` : "";
	const creating = !current;
	const heading = creating ? `Creating ${esc(displayTitle)}` : `Editing ${esc(displayTitle)}${section !== null && !Number.isNaN(section) ? ` (section)` : ""}`;
	const body = `${autoNote}${creating && kind === "missing" ? `<div class="mw-editnotice">You are creating a new page. Write the page text below; <code>[[links]]</code>, <code>'''bold'''</code> and <code>## headings</code> work like on Wikipedia.</div>` : ""}
<div id="wikiPreview"></div>
<form id="editform" data-title="${esc(displayTitle)}" data-section="${section !== null && !Number.isNaN(section) ? section : ""}" data-basesha="${current ? esc(current.sha) : ""}" data-created="${creating ? 1 : 0}">
<div class="toolbar" role="toolbar">
 <button type="button" data-wrap="'''|'''|Bold text" title="Bold"><b>B</b></button>
 <button type="button" data-wrap="''|''|Italic text" title="Italic"><i>I</i></button>
 <button type="button" data-wrap="[[|]]|Page name" title="Internal link">🔗</button>
 <button type="button" data-wrap="[|](https://)|link text" title="External link">🌐</button>
 <span class="sep"></span>
 <button type="button" data-line="## |Heading" title="Heading">H2</button>
 <button type="button" data-line="### |Subheading" title="Subheading">H3</button>
 <button type="button" data-line="- |List item" title="Bulleted list">•≡</button>
 <button type="button" data-line="1. |List item" title="Numbered list">1≡</button>
 <span class="sep"></span>
 <button type="button" data-wrap="![|](/images/file.png)|caption" title="Image">🖼</button>
 <button type="button" data-insert="\n| Header | Header |\n|---|---|\n| Cell | Cell |\n" title="Table">▦</button>
 <button type="button" data-wrap="[[Category:|]]|Name" title="Category">🏷</button>
 <span class="sep"></span>
 <a class="tb-help" href="${wiki.urlOf("Help:Editing")}" target="_blank">Help</a>
</div>
<textarea id="wpTextbox1" name="text" rows="25" spellcheck="true">${esc(textValue)}</textarea>
<div class="editOptions">
 <label for="wpSummary">Summary:</label>
 <input id="wpSummary" name="summary" maxlength="300" placeholder="Briefly describe your changes" value="${section !== null && !Number.isNaN(section) && current ? esc("/* " + (W.getSection(current.text, section).match(/^#{2,3}\s*(.+)$/m) || ["", ""])[1].trim() + " */ ") : ""}">
 <label class="minor"><input type="checkbox" id="wpMinoredit"> This is a minor edit</label>
 <div class="editButtons">
  <button type="submit" id="wpSave" class="primary">${creating ? "Save page" : "Save changes"}</button>
  <button type="button" id="wpPreview">Show preview</button>
  ${creating ? "" : `<button type="button" id="wpDiff">Show changes</button>`}
  <a href="${wiki.urlOf(displayTitle)}" class="cancel">Cancel</a>
 </div>
 <p class="editHelp">Saving publishes your changes immediately.</p>
</div>
</form>`;
	return send(res, 200, wiki.layout({title: creating ? `Creating ${displayTitle}` : `Editing ${displayTitle}`, displayTitle: heading, page: pageObj, tab: "edit", body, subtitle: "", kind: "edit", scripts: ["/assets/edit.js"]}));
}

async function historyPage(req, res, title, user) {
	const {wiki} = await getWiki({user});
	const {page, rel} = sourceFor(wiki, title);
	const displayTitle = page ? page.title : W.cleanTitle(title);
	const pageObj = page || {title: displayTitle, kind: "missing", url: wiki.urlOf(displayTitle)};
	if (!rel) return send(res, 200, wiki.layout({title: `${displayTitle}: Revision history`, page: pageObj, tab: "history", body: `<p>This page is generated automatically and has no edit history.</p>`}));
	const hist = await store.history(rel, 100).catch(e => ({error: e.message}));
	if (hist.error) return send(res, 500, wiki.layout({title: `${displayTitle}: Revision history`, page: pageObj, tab: "history", body: `<p>Couldn't load the history: ${esc(hist.error)}</p>`}));
	const auto = page && (page.kind === "station" || page.kind === "line");
	const items = hist.map((h, i) => {
		const {summary} = parseCommitMessage(h.message);
		const cur = i === 0 ? "cur" : `<a href="${wiki.urlOf(displayTitle, `action=diff&oldid=${h.sha}&diff=${hist[0].sha}`)}">cur</a>`;
		const prev = i === hist.length - 1 ? "prev" : `<a href="${wiki.urlOf(displayTitle, `action=diff&oldid=${hist[i + 1].sha}&diff=${h.sha}`)}">prev</a>`;
		return `<li>(${cur} | ${prev}) <a href="${wiki.urlOf(displayTitle, "oldid=" + h.sha)}">${wiki.fmtDateTime(h.date)}</a> <span class="history-user">${esc(h.author)}</span> ${/\(minor edit\)$/.test(summary) ? `<abbr class="minoredit" title="This is a minor edit">m</abbr> ` : ""}<span class="comment">(${esc(summary.replace(/ \(minor edit\)$/, ""))})</span></li>`;
	}).join("");
	const body = (auto ? `<p class="mw-editnotice">This history covers the text written on this page. The infobox and tables come from the railway map.</p>` : "") +
		(hist.length ? `<p>Diff selection: click <b>cur</b> to compare with the latest version, <b>prev</b> to compare with the version before it.</p><ul class="history">${items}</ul>` : `<p>There is no edit history for this page yet.</p>`);
	return send(res, 200, wiki.layout({title: `${displayTitle}: Revision history`, displayTitle: `${esc(displayTitle)}: Revision history`, page: pageObj, tab: "history", body, subtitle: `<div class="siteSub"><a href="${wiki.urlOf(displayTitle)}">← ${esc(displayTitle)}</a></div>`}));
}

async function diffPage(req, res, title, user) {
	const {wiki} = await getWiki({user});
	const {page, rel} = sourceFor(wiki, title);
	const displayTitle = page ? page.title : W.cleanTitle(title);
	const pageObj = page || {title: displayTitle, kind: "missing", url: wiki.urlOf(displayTitle)};
	const [a, b] = await Promise.all([store.getFile(rel, String(req.query.oldid)), store.getFile(rel, String(req.query.diff))]);
	const hist = await store.history(rel, 100).catch(() => []);
	const info = sha => {
		const h = hist.find(x => x.sha === sha);
		return h ? `<a href="${wiki.urlOf(displayTitle, "oldid=" + sha)}">Revision as of ${wiki.fmtDateTime(h.date)}</a><br><small>${esc(h.author)} (${esc(parseCommitMessage(h.message).summary)})</small>` : "Revision";
	};
	const table = diffTable(a ? a.text : "", b ? b.text : "", {oldLabel: info(String(req.query.oldid)), newLabel: info(String(req.query.diff))});
	const after = b ? `<h2 class="diff-currentversion-title">Revision as of ${(() => {
		const h = hist.find(x => x.sha === req.query.diff);
		return h ? wiki.fmtDateTime(h.date) : "";
	})()}</h2>` + wiki.articleHtml(page || {title: displayTitle, kind: "manual", categories: new Set()}, {sourceOverride: b.text, sectionLinks: false}).html : "";
	return send(res, 200, wiki.layout({title: `${displayTitle}: Difference between revisions`, displayTitle: `${esc(displayTitle)}: Difference between revisions`, page: pageObj, tab: "history", body: table + after, subtitle: ""}));
}

async function special(req, res, wiki, name, user) {
	const n = name.toLowerCase();
	const L = (title, body, extra = {}) => send(res, 200, wiki.layout({title, kind: "special", body, ...extra}));
	if (n === "allpages") return L("All pages", `<ul class="columns">${wiki.searchIndex().map(p => `<li><a href="${p.u}">${esc(p.t)}</a></li>`).join("")}</ul>`);
	if (n === "categories") return L("Categories", `<ul class="columns">${[...wiki.categories.keys()].sort().map(c => `<li><a href="${wiki.urlOf("Category:" + c)}">${esc(c)}</a> (${wiki.categories.get(c).length})</li>`).join("")}</ul>`);
	if (n === "search") return L("Search results", `<div id="search-results"><p>Loading…</p></div>`);
	if (n === "random") return L("Random page", `<p id="random-msg">Taking you to a random page…</p>`);
	if (n === "createpage") return L("Create a page", CAN_EDIT
		? `<form onsubmit="event.preventDefault();var t=this.t.value.trim();if(t)location.href='/wiki/'+encodeURIComponent(t.replace(/\\s+/g,'_'))+'?action=edit'"><p>Name of the new page:</p><input name="t" class="wide" autofocus> <button class="primary">Create page</button></form>`
		: `<p>Editing isn't switched on yet.</p>`);
	if (n === "userlogin") {
		if (!CAN_EDIT) return L("Log in", `<div class="mw-warning"><p>Logging in isn't switched on yet. Add <code>GITHUB_TOKEN</code> and <code>WIKI_PASSWORD</code> in Cloudflare (see <a href="${wiki.urlOf("Help:Setup")}">Help:Setup</a>).</p></div>`);
		return L("Log in", `<form id="loginform" class="login" data-returnto="${esc(req.query.returnto || "")}" data-returnaction="${esc(req.query.returnaction || "")}">
<label for="wpPassword">Password</label><input type="password" id="wpPassword" autocomplete="current-password" autofocus>
<label class="minor"><input type="checkbox" checked disabled> Keep me logged in (stays logged in on this browser until you log out)</label>
<button class="primary" type="submit">Log in</button><p id="loginError" class="error"></p></form>`, {scripts: ["/assets/edit.js"]});
	}
	if (n === "userlogout") return L("Log out", `<p>Logging out…</p><script>fetch("/api/wiki",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"logout"})}).then(()=>location.replace("/"))</script>`);
	if (n === "recentchanges") {
		const hist = await store.history(null, 60).catch(e => ({error: e.message}));
		if (hist.error) return L("Recent changes", `<p>Couldn't load recent changes: ${esc(hist.error)}</p>`);
		let lastDay = "";
		const out = hist.map(h => {
			const day = wiki.fmtDate(h.date);
			const {title, summary} = parseCommitMessage(h.message);
			const head = day !== lastDay ? `</ul><h4>${day}</h4><ul class="history">` : "";
			lastDay = day;
			const page = title ? wiki.find(title) : null;
			const link = title ? `<a href="${wiki.urlOf(title)}" class="${page ? "" : "new"}">${esc(title)}</a>` : `<i>site update</i>`;
			const rel = page && page.file;
			const diff = rel ? `<a href="${wiki.urlOf(title, "action=history")}">hist</a>` : "hist";
			return `${head}<li>(${diff}) ${link}‎; ${new Date(h.date).toISOString().slice(11, 16)} . . <span class="history-user">${esc(h.author)}</span> <span class="comment">(${esc(summary)})</span></li>`;
		}).join("");
		return L("Recent changes", `<p>The latest changes to ${esc(config.siteName)}.</p><ul class="history">${out}</ul>`);
	}
	if (n === "upload") {
		if (!CAN_EDIT) return L("Upload file", `<p>Uploading isn't switched on yet.</p>`);
		if (!user) return L("Upload file", `<div class="mw-warning"><p>You need to <a href="${wiki.urlOf("Special:UserLogin", "returnto=Special:Upload")}">log in</a> to upload files.</p></div>`);
		return L("Upload file", `<form id="uploadform" class="upload"><p>Upload an image (PNG, JPG, GIF, WebP, up to 3 MB). Then use it on a page with <code>![caption](/images/name.png)</code> or <code>image: name.png</code> in an infobox.</p>
<label>Source file <input type="file" id="wpUploadFile" accept="image/*"></label>
<label>Destination filename <input id="wpDestFile" class="wide"></label>
<label>Summary <input id="wpUploadDescription" class="wide"></label>
<button class="primary" type="submit">Upload file</button><p id="uploadResult"></p></form>`, {scripts: ["/assets/edit.js"]});
	}
	return send(res, 404, wiki.layout({title: "No such special page", kind: "special", body: `<p>There is no special page called "${esc(name)}".</p>`}));
}

// ======================= POST handlers =======================
async function readJson(req) {
	if (req.body && typeof req.body === "object") return req.body;
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const raw = Buffer.concat(chunks).toString("utf8");
	try {
		return JSON.parse(raw || "{}");
	} catch (e) {
		return {};
	}
}

async function post(req, res) {
	const body = await readJson(req);
	const op = body.op;
	const user = isLoggedIn(req);
	if (op === "login") {
		if (!CAN_EDIT) return sendJson(res, 400, {error: "Editing isn't set up yet."});
		await new Promise(r => setTimeout(r, 400)); // slow down password guessing
		if (!checkPassword(body.password)) return sendJson(res, 401, {error: "Incorrect password. Please try again."});
		return sendJson(res, 200, {ok: true}, {"Set-Cookie": sessionCookie()});
	}
	if (op === "logout") return sendJson(res, 200, {ok: true}, {"Set-Cookie": "gfw=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"});
	if (!user) return sendJson(res, 401, {error: "You need to log in first."});

	if (op === "preview" || op === "changes" || op === "save") {
		const title = W.cleanTitle(body.title);
		if (!title || /^Special:/i.test(title)) return sendJson(res, 400, {error: "Bad page title."});
		const {wiki} = await getWiki({fresh: op === "save", user});
		const {page, rel, kind} = sourceFor(wiki, title);
		if (!rel) return sendJson(res, 400, {error: "This page can't be edited."});
		const current = await store.getFile(rel);
		const section = body.section !== "" && body.section !== undefined && body.section !== null ? parseInt(body.section, 10) : null;
		let fullText = String(body.text || "").replace(/\r\n/g, "\n");
		if (current && section !== null && !Number.isNaN(section)) {
			const merged = W.replaceSection(current.text, section, fullText);
			if (merged === null) return sendJson(res, 409, {conflict: true, error: "The section no longer exists."});
			fullText = merged;
		}
		if (!fullText.endsWith("\n")) fullText += "\n";

		if (op === "preview") {
			const p = page || {title, kind: "manual", categories: new Set()};
			const {html, categories} = wiki.articleHtml(p, {sourceOverride: fullText, sectionLinks: false});
			const cats = categories.size ? `<div class="catlinks"><b>Categories</b>: ${[...categories].map(esc).join(" | ")}</div>` : "";
			return sendJson(res, 200, {html: `<div class="previewnote"><h2>Preview</h2><p><b>Remember that this is only a preview.</b> Your changes have not yet been saved! <a href="#editform">→ Go to editing area</a></p></div><div class="body preview">${html}${cats}</div>`});
		}
		if (op === "changes") {
			return sendJson(res, 200, {html: diffTable(current ? current.text : "", fullText, {oldLabel: "Latest revision", newLabel: "Your text"})});
		}
		// save
		if (current && body.baseSha && current.sha !== body.baseSha) {
			return sendJson(res, 409, {conflict: true, error: "Edit conflict: someone (or another tab) saved this page after you started editing. Copy your text, reload the editor, and apply your changes again."});
		}
		if (current && current.text === fullText) return sendJson(res, 200, {ok: true, url: wiki.urlOf(page ? page.title : title), nochange: true});
		const result = await store.putFile(rel, fullText, commitMessage(page ? page.title : title, body.summary, !!body.minor, !current), current ? current.sha : undefined);
		if (!result.ok && result.conflict) return sendJson(res, 409, {conflict: true, error: "Edit conflict: the page changed while you were editing. Copy your text, reload, and try again."});
		return sendJson(res, 200, {ok: true, url: wiki.urlOf(page ? page.title : title, "saved=1&fresh=1")});
	}

	if (op === "upload") {
		const name = String(body.name || "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
		const ext = path.extname(name).toLowerCase();
		if (!name || !MIME[ext]) return sendJson(res, 400, {error: "Use a .png, .jpg, .gif, .webp or .svg file name."});
		const data = Buffer.from(String(body.data || ""), "base64");
		if (!data.length || data.length > 3 * 1024 * 1024) return sendJson(res, 400, {error: "The file must be smaller than 3 MB."});
		const rel = `pages/images/${name}`;
		const existing = await store.getFile(rel).catch(() => null);
		const result = await store.putFile(rel, data, `File:${name}: ${String(body.summary || "Uploaded file").slice(0, 200)}\n\nWiki-Edit: File:${name}`, existing ? existing.sha : undefined);
		if (!result.ok) return sendJson(res, 409, {error: "Upload conflict, please try again."});
		return sendJson(res, 200, {ok: true, url: `/images/${name}`, name});
	}
	return sendJson(res, 400, {error: "Unknown request."});
}

// ======================= track map upload (from the game) =======================
async function readRaw(req) {
	let body;
	try {
		body = req.body;
	} catch (e) { /* not parsed */ }
	if (Buffer.isBuffer(body)) return body;
	if (typeof body === "string") return Buffer.from(body, "binary");
	const chunks = [];
	let size = 0;
	for await (const c of req) {
		size += c.length;
		if (size > TRACK_MAX_BYTES) throw Object.assign(new Error("too large"), {status: 413});
		chunks.push(c);
	}
	return Buffer.concat(chunks);
}

async function uploadTrackMap(req, res) {
	if (!config.trackMapPublicKey) return sendJson(res, 400, {error: "No upload key is set up."});
	if (!store.canWrite) return sendJson(res, 503, {error: "The wiki can't save files (no GitHub token)."});
	let gz;
	try {
		gz = await readRaw(req);
	} catch (e) {
		return sendJson(res, e.status || 400, {error: e.message});
	}
	if (!gz.length || gz.length > TRACK_MAX_BYTES) return sendJson(res, 413, {error: "The map data is empty or too large."});
	const signature = Buffer.from(String(req.headers["x-greenfield-signature"] || ""), "base64");
	let valid = false;
	try {
		const key = crypto.createPublicKey({key: Buffer.from(config.trackMapPublicKey, "base64"), format: "der", type: "spki"});
		valid = signature.length === 64 && crypto.verify(null, gz, key, signature);
	} catch (e) {
		valid = false;
	}
	if (!valid) return sendJson(res, 401, {error: "Bad signature."});
	let data;
	try {
		data = JSON.parse(zlib.gunzipSync(gz).toString("utf8"));
	} catch (e) {
		return sendJson(res, 400, {error: "The map data isn't readable."});
	}
	if (!data || data.v !== 1 || !Array.isArray(data.dims) || !data.dims.length || !Number(data.generated)) return sendJson(res, 400, {error: "Unexpected map data."});
	const snapshot = await store.getSnapshot(true);
	const current = getTrackData(snapshot).data;
	if (current && Number(current.generated) >= Number(data.generated)) return sendJson(res, 200, {ok: true, unchanged: true, reason: "older"});
	if (current && current.hash && current.hash === data.hash) return sendJson(res, 200, {ok: true, unchanged: true});
	const existing = await store.getFile(TRACK_FILE).catch(() => null);
	const tracks = data.dims.reduce((n, d) => n + (d.tracks ? d.tracks.length : 0), 0);
	const message = `Track map updated from the game (${tracks.toLocaleString("en-US")} tracks)`;
	let result = await store.putFile(TRACK_FILE, gz, message, existing ? existing.sha : undefined);
	if (!result.ok && result.conflict) {
		const again = await store.getFile(TRACK_FILE).catch(() => null);
		result = await store.putFile(TRACK_FILE, gz, message, again ? again.sha : undefined);
	}
	if (!result.ok) return sendJson(res, 409, {error: "Couldn't save the map, please try again."});
	return sendJson(res, 200, {ok: true, tracks});
}

// ======================= live trains (from the game, while the world is open) =======================
// The Greenfield mod sends the trains' positions (signed with the track map key) every few seconds while the world is
// open. They're kept in Vercel's runtime cache for a minute - nothing is written to the repo. The system map asks
// /system-map/api/live; the reply to the game says whether anyone has asked lately, so it only sends often then.
const LIVE_KEY = "gf-live-trains";
const WATCH_KEY = "gf-live-watched";
const LIVE_FRESH_MS = 20000;
const LIVE_MAX_BYTES = 1024 * 1024;
let liveCache = null;
const cache = () => { if (!liveCache) throw new Error("Live state binding unavailable"); return liveCache; };

function verifySigned(buffer, req) {
	if (!config.trackMapPublicKey) return false;
	const signature = Buffer.from(String(req.headers["x-greenfield-signature"] || ""), "base64");
	try {
		const key = crypto.createPublicKey({key: Buffer.from(config.trackMapPublicKey, "base64"), format: "der", type: "spki"});
		return signature.length === 64 && crypto.verify(null, buffer, key, signature);
	} catch (e) {
		return false;
	}
}

async function uploadLive(req, res) {
	let gz;
	try {
		gz = await readRaw(req);
	} catch (e) {
		return sendJson(res, e.status || 400, {error: e.message});
	}
	if (!gz.length || gz.length > LIVE_MAX_BYTES) return sendJson(res, 413, {error: "Empty or too large."});
	if (!verifySigned(gz, req)) return sendJson(res, 401, {error: "Bad signature."});
	let data;
	try {
		data = JSON.parse(zlib.gunzipSync(gz).toString("utf8"));
	} catch (e) {
		return sendJson(res, 400, {error: "Unreadable."});
	}
	const now = Date.now();
	const time = Number(data && data.time);
	if (!time || !Array.isArray(data.vehicles) || Math.abs(now - time) > 120000) return sendJson(res, 400, {error: "Unexpected data (check the computer's clock)."});
	const c = cache();
	const current = await c.get(LIVE_KEY).catch(() => null);
	if (!current || Number(current.time) < time) await c.set(LIVE_KEY, {time, received: now, paused: !!data.paused, vehicles: data.vehicles}, {ttl: 60, name: "live trains"});
	const watched = Number(await c.get(WATCH_KEY).catch(() => null)) || 0;
	return sendJson(res, 200, {ok: true, trains: data.vehicles.length, watched: now - watched < 90000});
}

async function liveTrains(res) {
	const c = cache();
	const now = Date.now();
	const [live, watched] = await Promise.all([c.get(LIVE_KEY).catch(() => null), c.get(WATCH_KEY).catch(() => null)]);
	if (!watched || now - Number(watched) > 20000) c.set(WATCH_KEY, now, {ttl: 300, name: "live trains watched"}).catch(() => null);
	const fresh = live && now - Number(live.received || live.time) < LIVE_FRESH_MS;
	return sendJson(res, 200, {code: 200, currentTime: now, text: "OK", version: 1,
		data: fresh ? {live: true, time: Number(live.time), received: Number(live.received), paused: !!live.paused, vehicles: live.vehicles} : {live: false, vehicles: []}},
	{"Cache-Control": "public, max-age=0, s-maxage=2"});
}

// ======================= entry =======================
module.exports = async (req, res) => {
	try {
		await W.loadMarked();
		const url = new URL(req.url, "http://x");
		req.query = req.query || Object.fromEntries(url.searchParams);
		if (req.method === "POST" && req.query.upload === "trackmap") return await uploadTrackMap(req, res);
		if (req.method === "POST" && req.query.upload === "live") return await uploadLive(req, res);
		if (req.query.special === "mtrmap" && req.query.name === "live") return await liveTrains(res);
		if (req.query.special === "mtrmap") return await systemMapApi(req, res);
		if (req.method === "POST") return await post(req, res);
		const user = isLoggedIn(req);

		if (req.query.image) {
			const {snapshot} = await getWiki({user});
			const name = String(req.query.image).replace(/[^A-Za-z0-9._-]+/g, "_");
			const file = snapshot.files.get(`pages/images/${name}`);
			if (!file) return send(res, 404, "Not found");
			res.statusCode = 200;
			res.setHeader("Content-Type", MIME[path.extname(name).toLowerCase()] || "application/octet-stream");
			res.setHeader("Cache-Control", "public, max-age=300");
			return res.end(file);
		}
		if (req.query.special === "trackmap") {
			const snapshot = await store.getSnapshot();
			const {served: gz} = getTrackData(snapshot);
			if (!gz) return sendJson(res, 404, {error: "No track map yet. Close the world in Minecraft to publish it."});
			const etag = `"${crypto.createHash("sha1").update(gz).digest("hex")}"`;
			if (req.headers["if-none-match"] === etag) {
				res.statusCode = 304;
				return res.end();
			}
			res.statusCode = 200;
			res.setHeader("Content-Type", "application/json; charset=utf-8");
			res.setHeader("Content-Encoding", "gzip");
			res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
			res.setHeader("ETag", etag);
			return res.end(gz);
		}
		if (req.query.special === "map") {
			const {wiki} = await getWiki({user});
			return send(res, 200, wiki.trackMapPage(), {"Cache-Control": "no-store"});
		}
		if (req.query.special === "stations") return await stationsApi(req, res, user);
		if (req.query.special === "index") {
			const {wiki} = await getWiki({user});
			return sendJson(res, 200, wiki.searchIndex(), {"Cache-Control": "public, max-age=10"});
		}

		// keep the login alive: renew the cookie on every page visit
		if (user) res.setHeader("Set-Cookie", sessionCookie());

		const title = titleFromQuery(req.query);
		const action = String(req.query.action || "view");
		if (action === "edit" || action === "submit") return await editPage(req, res, title, user);
		if (action === "history") return await historyPage(req, res, title, user);
		if (action === "diff" || req.query.diff) return await diffPage(req, res, title, user);
		return await viewArticle(req, res, title, user);
	} catch (e) {
		console.error(e);
		send(res, 500, `<!DOCTYPE html><meta charset="utf-8"><title>Error</title><link rel="stylesheet" href="/assets/wiki.css"><div style="padding:40px;font-family:sans-serif"><h1>Something went wrong</h1><p>${esc(e.message)}</p><p><a href="/">Main page</a></p></div>`);
	}
};

module.exports.configureLiveCache = value => { liveCache = value; };
