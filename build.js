// Greenfield Wiki builder
// Turns pages/**/*.md (your articles) + the Greenfield map snapshot (stations & lines) into a
// Wikipedia-style static site in dist/. Vercel runs this on every push.
"use strict";
const fs = require("fs");
const path = require("path");
const {marked} = require("marked");
const config = require("./wiki.config.json");

const ROOT = __dirname;
const OUT = path.join(ROOT, "dist");
const PAGES = path.join(ROOT, "pages");
const REPO = process.env.WIKI_REPO || config.repo;          // e.g. kirklandwaterbot/greenfield-wiki
const BRANCH = process.env.VERCEL_GIT_COMMIT_REF || config.branch || "main";
const MAP_DATA_URL = (process.env.MAP_DATA_URL || config.mapDataUrl || "").replace(/\/+$/, "");
const BUILT = new Date();

// ======================= small helpers =======================
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = c => "#" + ((Number(c) || 0) & 0xFFFFFF).toString(16).padStart(6, "0");
const textOn = c => {
	const v = (Number(c) || 0) & 0xFFFFFF;
	return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 > 0.6 ? "#000" : "#fff";
};
const slugOf = title => String(title).trim().replace(/[\/\\?#%<>"|*]+/g, "-").replace(/\s+/g, "_");
const urlOf = title => "/wiki/" + encodeURIComponent(slugOf(title)).replace(/%3A/gi, ":");
const norm = title => slugOf(title).toLowerCase();
const nameParts = name => String(name || "").split("|").map(s => s.trim()).filter(Boolean);
const isLatin = s => /[A-Za-z]/.test(s) && !/[　-鿿가-힯]/.test(s);
const fmtDate = d => d.toLocaleDateString("en-GB", {day: "numeric", month: "long", year: "numeric", timeZone: "UTC"});
const typeLabel = t => ({
	train_normal: "rapid transit", train_light_rail: "light rail", train_high_speed: "high-speed rail",
	boat_normal: "ferry", boat_light_rail: "water bus", boat_high_speed: "fast ferry",
	cable_car_normal: "cable car", airplane_normal: "air", bus_normal: "bus",
}[String(t || "").toLowerCase()] || "rail");

function mainTitle(name) {
	const parts = nameParts(name);
	if (!parts.length) return "Unnamed";
	return parts.find(isLatin) || parts[0];
}
function otherNames(name) {
	const main = mainTitle(name);
	return nameParts(name).filter(p => p !== main);
}

// Minimal YAML front matter: key: value | key: [a, b] | key: then indented "- item" or "sub: value"
function parseFrontMatter(text) {
	const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!m) return {meta: {}, body: text};
	const meta = {};
	let current = null;
	for (const raw of m[1].split(/\r?\n/)) {
		if (!raw.trim() || raw.trim().startsWith("#")) continue;
		const indented = /^\s+/.test(raw);
		const line = raw.trim();
		if (indented && current) {
			if (line.startsWith("- ")) {
				if (!Array.isArray(meta[current])) meta[current] = [];
				meta[current].push(unquote(line.slice(2)));
			} else {
				const i = line.indexOf(":");
				if (i > 0) {
					if (typeof meta[current] !== "object" || Array.isArray(meta[current])) meta[current] = {};
					meta[current][line.slice(0, i).trim()] = unquote(line.slice(i + 1).trim());
				}
			}
			continue;
		}
		const i = line.indexOf(":");
		if (i <= 0) continue;
		const key = line.slice(0, i).trim();
		const value = line.slice(i + 1).trim();
		current = key;
		if (!value) meta[key] = "";
		else if (value.startsWith("[") && value.endsWith("]")) meta[key] = value.slice(1, -1).split(",").map(v => unquote(v.trim())).filter(Boolean);
		else meta[key] = unquote(value);
	}
	return {meta, body: text.slice(m[0].length)};
}
function unquote(v) {
	return v.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

function walkFiles(dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
		const p = path.join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(p, out);
		else out.push(p);
	}
	return out;
}

// ======================= map data =======================
async function loadMapData() {
	const results = [];
	if (MAP_DATA_URL) {
		for (let d = 0; d < 16; d++) {
			try {
				const res = await fetch(`${MAP_DATA_URL}/stations-and-routes-${d}.json`);
				if (!res.ok) break;
				const json = await res.json();
				results.push({index: d, data: json.data || json});
			} catch (e) {
				break;
			}
		}
		console.log(results.length ? `Map data: ${results.length} dimension(s) from ${MAP_DATA_URL}` : `Map data: nothing at ${MAP_DATA_URL}`);
	}
	if (!results.length) {
		const dir = path.join(ROOT, "data");
		if (fs.existsSync(dir)) {
			for (const f of fs.readdirSync(dir).filter(f => /^stations-and-routes-\d+\.json$/.test(f))) {
				const json = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
				results.push({index: parseInt(f.match(/\d+/)[0]), data: json.data || json});
			}
			if (results.length) console.log(`Map data: ${results.length} dimension(s) from data/`);
		}
	}
	return results.sort((a, b) => a.index - b.index);
}

function buildNetwork(dims) {
	const stations = new Map();   // key `${dim}:${id}`
	const lines = new Map();      // key `${dim}:${name}:${color}`
	for (const {index, data} of dims) {
		const dimName = (data.dimensions && data.dimensions[index]) || `dimension ${index}`;
		const info = new Map((data.stations || []).map(s => [s.id, s]));
		const seen = new Set();
		for (const r of data.routes || []) {
			if (r.hidden || !r.stations || r.stations.length < 2) continue;
			const ids = r.stations.map(s => s.id);
			const k = `${r.name}\u0000${r.color}\u0000`;
			if (seen.has(k + ids.join(",")) || seen.has(k + [...ids].reverse().join(","))) continue;
			seen.add(k + ids.join(","));
			const lineKey = `${index}:${r.name}:${r.color}`;
			if (!lines.has(lineKey)) lines.set(lineKey, {key: lineKey, dim: index, dimName, name: r.name, number: r.number, color: r.color, type: r.type, routes: []});
			lines.get(lineKey).routes.push(r);
			for (const s of r.stations) {
				const sKey = `${index}:${s.id}`;
				if (!stations.has(sKey)) {
					const si = info.get(s.id) || {};
					stations.set(sKey, {key: sKey, id: s.id, dim: index, dimName, name: si.name || s.name, zone: si.zone1 || 0, connections: si.connections || [], platforms: new Set(), lines: new Set(), xs: [], zs: [], ys: []});
				}
				const st = stations.get(sKey);
				st.platforms.add(`${s.x},${s.y},${s.z}`);
				st.lines.add(lineKey);
				st.xs.push(s.x);
				st.ys.push(s.y);
				st.zs.push(s.z);
			}
		}
	}
	const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0;
	for (const st of stations.values()) {
		st.x = avg(st.xs);
		st.y = avg(st.ys);
		st.z = avg(st.zs);
	}
	return {stations, lines};
}

// ======================= page registry =======================
const pages = new Map(); // norm(title) -> page
function addPage(page) {
	let title = page.title;
	let n = 2;
	while (pages.has(norm(title))) title = `${page.title} (${n++})`;
	page.title = title;
	page.url = urlOf(title);
	pages.set(norm(title), page);
	return page;
}
const findPage = title => pages.get(norm(title));

// [[Page]] / [[Page|label]] / [[Category:X]] -> links (red if the page doesn't exist)
function wikiLinks(text, page) {
	return text.replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (all, target, label) => {
		target = target.trim();
		if (/^category:/i.test(target)) {
			if (page) page.categories.add(target.replace(/^category:\s*/i, ""));
			return "";
		}
		const found = findPage(target);
		const text = label || target;
		return found
			? `<a href="${found.url}" title="${esc(found.title)}">${esc(text)}</a>`
			: `<a href="${urlOf(target)}" class="new" title="${esc(target)} (page does not exist)">${esc(text)}</a>`;
	});
}

// ======================= GitHub links =======================
const gh = REPO ? `https://github.com/${REPO}` : null;
const editUrl = file => gh ? `${gh}/edit/${BRANCH}/${file.split(path.sep).join("/")}` : null;
const historyUrl = file => gh ? `${gh}/commits/${BRANCH}/${file.split(path.sep).join("/")}` : null;
function createUrl(file, template) {
	if (!gh) return null;
	const rel = file.split(path.sep).join("/");
	const dir = path.posix.dirname(rel);
	return `${gh}/new/${BRANCH}/${dir}?filename=${encodeURIComponent(path.posix.basename(rel))}&value=${encodeURIComponent(template)}`;
}

// ======================= HTML pieces =======================
function lineChip(line, link = true) {
	const label = line.number || mainTitle(line.name);
	const chip = `<span class="chip" style="background:${hex(line.color)};color:${textOn(line.color)}">${esc(label)}</span>`;
	return link && line.page ? `<a href="${line.page.url}" title="${esc(line.page.title)}" class="chip-link">${chip}</a>` : chip;
}
function infobox(title, color, rows, subtitle) {
	const head = `<tr><th colspan="2" class="ib-title"${color ? ` style="background:${hex(color)};color:${textOn(color)}"` : ""}>${esc(title)}</th></tr>` +
		(subtitle ? `<tr><td colspan="2" class="ib-sub">${subtitle}</td></tr>` : "");
	const body = rows.filter(r => r && r[1] !== undefined && r[1] !== null && r[1] !== "").map(([k, v]) =>
		k === null ? `<tr><th colspan="2" class="ib-section">${v}</th></tr>` : `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join("");
	return `<table class="infobox">${head}${body}</table>`;
}

// ======================= auto articles =======================
function makeNetworkPages(net) {
	// Line titles
	for (const line of net.lines.values()) {
		const base = mainTitle(line.name);
		const title = /line|線|綫|线/i.test(base) ? base : `${base} line`;
		line.page = addPage({title, kind: "line", line, categories: new Set(["Lines", `${typeLabel(line.type)} lines`.replace(/^\w/, c => c.toUpperCase())])});
	}
	// Station titles (disambiguate by dimension / line if needed)
	const byTitle = new Map();
	for (const st of net.stations.values()) {
		const t = mainTitle(st.name);
		if (!byTitle.has(t)) byTitle.set(t, []);
		byTitle.get(t).push(st);
	}
	for (const [t, list] of byTitle) {
		for (const st of list) {
			let title = t;
			if (findPage(title) || list.length > 1) {
				const dimShort = String(st.dimName).replace(/^.*[\/:]/, "").replace(/_/g, " ");
				title = list.length > 1 && new Set(list.map(s => s.dim)).size > 1 ? `${t} (${dimShort})` : `${t} station`;
			}
			st.page = addPage({title, kind: "station", station: st, categories: new Set(["Stations"])});
			for (const lk of st.lines) {
				const line = net.lines.get(lk);
				st.page.categories.add(`${mainTitle(line.name)} stations`);
			}
		}
	}
}

function overlayFor(kind, title) {
	const rel = path.join("pages", kind === "station" ? "stations" : "lines", slugOf(title) + ".md");
	const abs = path.join(ROOT, rel);
	return {rel, exists: fs.existsSync(abs), abs};
}

function renderStation(page, net) {
	const st = page.station;
	const lines = [...st.lines].map(k => net.lines.get(k));
	const others = otherNames(st.name);
	const lineLinks = lines.map(l => `[[${l.page.title}]]`);
	const listText = lineLinks.length > 1 ? lineLinks.slice(0, -1).join(", ") + " and " + lineLinks[lineLinks.length - 1] : lineLinks[0];
	let lead = `'''${esc(mainTitle(st.name))}'''${others.length ? ` (${others.map(esc).join(" / ")})` : ""} is a station on the ${listText} of the [[${config.networkPage}]]` +
		`${String(st.dimName).includes("overworld") ? "" : ` in ${esc(st.dimName)}`}.`;
	if (lines.length > 1) lead += ` It is an interchange between ${lines.length} lines.`;

	// Services: preceding / following station for every route through here
	const rows = [];
	for (const line of lines) {
		for (const r of line.routes) {
			const i = r.stations.findIndex(s => s.id === st.id);
			if (i < 0) continue;
			const circular = r.circularState && r.circularState !== "NONE";
			const prev = i > 0 ? r.stations[i - 1] : circular ? r.stations[r.stations.length - 1] : null;
			const next = i < r.stations.length - 1 ? r.stations[i + 1] : circular ? r.stations[0] : null;
			const link = s => {
				if (!s) return `<i>Terminus</i>`;
				const other = net.stations.get(`${st.dim}:${s.id}`);
				return other && other.page ? `[[${other.page.title}]]` : esc(mainTitle(s.name));
			};
			const toward = (s) => s ? ` <small>toward ${esc(mainTitle(s.name))}</small>` : "";
			rows.push(`<tr><td>${link(prev)}${prev ? toward(r.stations[0]) : ""}</td><td class="svc-line" style="border-left:6px solid ${hex(line.color)};border-right:6px solid ${hex(line.color)}">${lineChip(line)} [[${line.page.title}|${esc(mainTitle(line.name))}]]</td><td>${link(next)}${next ? toward(r.stations[r.stations.length - 1]) : ""}</td></tr>`);
		}
	}
	const services = rows.length ? `<h2 id="Services">Services</h2><table class="wikitable succession"><tr><th>Preceding station</th><th>Line</th><th>Following station</th></tr>${[...new Set(rows)].join("")}</table>` : "";

	const box = infobox(mainTitle(st.name), null, [
		others.length ? ["Other names", others.map(esc).join("<br>")] : null,
		["Lines", lines.map(l => `${lineChip(l)} [[${l.page.title}|${esc(mainTitle(l.name))}]]`).join("<br>")],
		["Platforms", String(st.platforms.size)],
		st.zone ? ["Fare zone", String(st.zone)] : null,
		["Location", `X ${st.x}, Y ${st.y}, Z ${st.z}`],
		["Dimension", esc(st.dimName)],
	], `<span class="ib-subtitle">Station of the ${esc(config.networkName)}</span>`);

	return {box, lead, after: services};
}

function renderLine(page, net) {
	const line = page.line;
	const routes = [...line.routes].sort((a, b) => b.stations.length - a.stations.length);
	const main = routes[0];
	const ends = [main.stations[0], main.stations[main.stations.length - 1]];
	const circular = main.circularState && main.circularState !== "NONE";
	const stLink = s => {
		const st = net.stations.get(`${line.dim}:${s.id}`);
		return st && st.page ? `[[${st.page.title}]]` : esc(mainTitle(s.name));
	};
	let length = 0;
	for (let i = 1; i < main.stations.length; i++) length += Math.hypot(main.stations[i].x - main.stations[i - 1].x, main.stations[i].z - main.stations[i - 1].z);
	const others = otherNames(line.name);
	const lead = `The '''${esc(mainTitle(line.name))}'''${others.length ? ` (${others.map(esc).join(" / ")})` : ""}${line.number ? `, numbered ${esc(line.number)},` : ""} is a ${typeLabel(line.type)} line of the [[${config.networkPage}]]. ` +
		(circular ? `It is a circular line serving ${main.stations.length} stations.` : `It runs between ${stLink(ends[0])} and ${stLink(ends[1])}, serving ${main.stations.length} stations over about ${(length / 1000).toFixed(1)} km.`);

	const box = infobox(mainTitle(line.name), line.color, [
		others.length ? ["Other names", others.map(esc).join("<br>")] : null,
		line.number ? ["Number", esc(line.number)] : null,
		["Type", typeLabel(line.type).replace(/^\w/, c => c.toUpperCase())],
		[circular ? "Loop via" : "Termini", circular ? stLink(ends[0]) : `${stLink(ends[0])}<br>${stLink(ends[1])}`],
		["Stations", String(main.stations.length)],
		["Length", `${Math.round(length).toLocaleString("en-US")} blocks (${(length / 1000).toFixed(1)} km)`],
		["Dimension", esc(line.dimName)],
	], `<span class="ib-subtitle">Line of the ${esc(config.networkName)}</span>`);

	// Route diagram + station table
	let dist = 0;
	const diagram = main.stations.map((s, i) => {
		if (i > 0) dist += Math.hypot(s.x - main.stations[i - 1].x, s.z - main.stations[i - 1].z);
		const st = net.stations.get(`${line.dim}:${s.id}`);
		const transfers = st ? [...st.lines].filter(k => k !== line.key).map(k => net.lines.get(k)) : [];
		const end = i === 0 || i === main.stations.length - 1;
		return `<li class="${end && !circular ? "end" : ""}${transfers.length ? " ix" : ""}"><span class="stop"></span><span class="name">${stLink(s)}</span>` +
			`<span class="tr">${transfers.map(t => lineChip(t)).join(" ")}</span><span class="km">${(dist / 1000).toFixed(1)} km</span></li>`;
	}).join("");
	let after = `<h2 id="Route">Route</h2><ul class="route" style="--line:${hex(line.color)}">${diagram}</ul>`;
	if (circular) after += `<p><i>The line continues back to ${stLink(main.stations[0])}.</i></p>`;
	if (routes.length > 1) {
		after += `<h2 id="Services">Services</h2><p>This line has ${routes.length} service patterns:</p><ul>` +
			routes.map(r => `<li>${stLink(r.stations[0])} – ${stLink(r.stations[r.stations.length - 1])} (${r.stations.length} stations)</li>`).join("") + "</ul>";
	}
	return {box, lead, after};
}

// ======================= layout =======================
function layout({title, displayTitle, body, page, toc, kind}) {
	const tabs = page && page.edit ? `<a class="tab" href="${page.edit}" target="_blank" rel="noopener">Edit</a>` + (page.history ? `<a class="tab" href="${page.history}" target="_blank" rel="noopener">View history</a>` : "") : "";
	const cats = page && page.categories && page.categories.size ? `<div class="catlinks"><a href="${urlOf("Special:Categories")}">Categories</a>: <ul>${[...page.categories].sort().map(c => `<li><a href="${urlOf("Category:" + c)}">${esc(c)}</a></li>`).join("")}</ul></div>` : "";
	const nav = (href, text) => `<li><a href="${href}">${text}</a></li>`;
	return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - ${esc(config.siteName)}</title>
<link rel="stylesheet" href="/assets/wiki.css"><link rel="icon" href="/assets/logo.svg">
</head><body class="${kind || "article"}">
<header class="top">
 <button class="menu" aria-label="Main menu" onclick="document.body.classList.toggle('nav-open')">☰</button>
 <a class="brand" href="/"><img src="/assets/logo.svg" alt="" width="40" height="40"><span><b>${esc(config.siteName)}</b><small>${esc(config.tagline)}</small></span></a>
 <form class="search" action="${urlOf("Special:Search")}" autocomplete="off"><input type="search" name="q" placeholder="Search ${esc(config.siteName)}" aria-label="Search"><button>Search</button><ul class="suggest"></ul></form>
</header>
<div class="wrap">
<nav class="side"><h3>Main menu</h3><ul>
${nav("/", "Main page")}${nav(urlOf(config.networkPage), "The network")}${nav(urlOf("List of lines"), "Lines")}${nav(urlOf("List of stations"), "Stations")}${nav(urlOf("Special:AllPages"), "All pages")}${nav(urlOf("Special:Categories"), "Categories")}<li><a href="${urlOf("Special:Random")}" id="random-link">Random page</a></li>
</ul><h3>Contribute</h3><ul>
${nav(urlOf("Help:Editing"), "Help")}${gh ? nav(`${gh}/commits/${BRANCH}`, "Recent changes") : ""}${gh ? nav(`${gh}/new/${BRANCH}/pages?filename=New_page.md&value=${encodeURIComponent("---\ntitle: New page\ncategories: []\n---\n\n'''New page''' is ...\n")}`, "Create a page") : ""}
${config.mapUrl ? nav(config.mapUrl, "Interactive map") : ""}
</ul></nav>
<main class="content">
<div class="tabs"><span class="tab active">${kind === "special" ? "Special page" : "Article"}</span><span class="spacer"></span><span class="tab active">Read</span>${tabs}</div>
<h1 class="firstHeading">${displayTitle || esc(title)}</h1>
${kind === "special" ? "" : `<div class="siteSub">From ${esc(config.siteName)}, ${esc(config.tagline.replace(/^the /i, "the "))}</div>`}
<div class="body">${toc || ""}${body}</div>
${cats}
</main></div>
<footer class="foot">${page && page.updated ? `This page was last updated on ${fmtDate(page.updated)}. ` : ""}Site built on ${fmtDate(BUILT)}. ${esc(config.siteName)} is a fan wiki about the Minecraft world ${esc(config.worldName)}; it is not affiliated with Wikipedia or the Wikimedia Foundation.</footer>
<script src="/assets/wiki.js" defer></script>
</body></html>`;
}

function renderMarkdown(src, page) {
	// MediaWiki-style bold/italic and [[links]], except inside `code` and ``` code blocks, then Markdown
	const text = src.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => i % 2 === 1 ? part :
		wikiLinks(part.replace(/'''(.+?)'''/g, "<b>$1</b>").replace(/''(.+?)''/g, "<i>$1</i>"), page)).join("");
	let html = marked.parse(text, {gfm: true});
	// heading ids + TOC
	const toc = [];
	html = html.replace(/<h([23])>(.*?)<\/h\1>/g, (all, level, inner) => {
		const plain = inner.replace(/<[^>]+>/g, "");
		const id = slugOf(plain).replace(/[^\wÀ-￿-]/g, "");
		toc.push({level: Number(level), text: plain, id});
		return `<h${level} id="${id}">${inner}</h${level}>`;
	});
	return {html, toc};
}
function tocHtml(toc) {
	if (toc.length < 3) return "";
	let n2 = 0, n3 = 0;
	const items = toc.map(t => {
		if (t.level === 2) {
			n2++;
			n3 = 0;
			return `<li class="l2"><a href="#${t.id}"><span class="num">${n2}</span> ${esc(t.text)}</a></li>`;
		}
		n3++;
		return `<li class="l3"><a href="#${t.id}"><span class="num">${n2}.${n3}</span> ${esc(t.text)}</a></li>`;
	}).join("");
	return `<div class="toc"><div class="toc-title">Contents</div><ul>${items}</ul></div>`;
}

// ======================= main =======================
(async () => {
	fs.rmSync(OUT, {recursive: true, force: true});
	fs.mkdirSync(path.join(OUT, "wiki"), {recursive: true});
	fs.cpSync(path.join(ROOT, "assets"), path.join(OUT, "assets"), {recursive: true});
	if (fs.existsSync(path.join(ROOT, "pages", "images"))) fs.cpSync(path.join(ROOT, "pages", "images"), path.join(OUT, "images"), {recursive: true});

	// 1) your articles
	for (const file of walkFiles(PAGES).filter(f => f.endsWith(".md"))) {
		const rel = path.relative(ROOT, file);
		if (/^pages[\\/](stations|lines)[\\/]/.test(rel)) continue; // overlays for auto articles, handled below
		const {meta, body} = parseFrontMatter(fs.readFileSync(file, "utf8"));
		const title = meta.title || path.basename(file, ".md").replace(/_/g, " ");
		addPage({
			title, kind: "manual", meta, body, file: rel,
			categories: new Set([].concat(meta.categories || [])),
			updated: meta.updated ? new Date(meta.updated) : null,
		});
	}

	// 2) station & line articles from the map
	const dims = await loadMapData();
	const net = buildNetwork(dims);
	makeNetworkPages(net);
	for (const t of ["List of lines", "List of stations"]) if (!findPage(t)) addPage({title: t, kind: "list", categories: new Set(["Lists"])});

	// 3) category pages (collected after rendering, since [[Category:]] links add to them)
	const rendered = [];
	for (const page of pages.values()) {
		if (page.kind === "list") continue; // written further down
		let box = "", lead = "", after = "", bodyMd = "";
		if (page.kind === "manual") {
			bodyMd = page.body;
			if (page.meta.infobox && typeof page.meta.infobox === "object") {
				const ib = {...page.meta.infobox};
				const img = ib.image ? `<img src="${esc(ib.image.startsWith("/") || /^https?:/.test(ib.image) ? ib.image : "/images/" + ib.image.replace(/^images\//, ""))}" alt="">${ib.caption ? `<div class="ib-caption">${esc(ib.caption)}</div>` : ""}` : "";
				delete ib.image;
				delete ib.caption;
				const ibTitle = ib.title || page.title;
				delete ib.title;
				box = infobox(ibTitle, ib.color ? parseInt(String(ib.color).replace("#", ""), 16) : null,
					[img ? [null, img] : null, ...Object.entries(ib).filter(([k]) => k !== "color").map(([k, v]) => [k, wikiLinks(esc(v), page)])]);
			}
			page.edit = editUrl(page.file);
			page.history = historyUrl(page.file);
		} else {
			const r = page.kind === "station" ? renderStation(page, net) : renderLine(page, net);
			box = r.box;
			lead = r.lead;
			after = r.after;
			const ov = overlayFor(page.kind, page.title);
			if (ov.exists) {
				const {meta, body} = parseFrontMatter(fs.readFileSync(ov.abs, "utf8"));
				bodyMd = body;
				[].concat(meta.categories || []).forEach(c => page.categories.add(c));
				page.edit = editUrl(ov.rel);
				page.history = historyUrl(ov.rel);
			} else {
				page.edit = createUrl(ov.rel, `---\ncategories: []\n---\n\n== History ==\n\nWrite about ${page.title} here. The infobox and services table are filled in automatically from the map.\n`.replace(/^== (.*) ==$/m, "## $1"));
			}
		}
		const leadHtml = lead ? marked.parse(wikiLinks(lead.replace(/'''(.+?)'''/g, "<b>$1</b>"), page)) : "";
		const md = renderMarkdown(bodyMd, page);
		const afterHtml = after ? wikiLinks(after, page) : "";
		const toc = page.title === config.mainPage ? "" : tocHtml([...md.toc, ...[...afterHtml.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)].map(m => ({level: 2, id: m[1], text: m[2]}))]);
		rendered.push({page, html: wikiLinks(box, page) + leadHtml + md.html.replace(/\{\{network-stats\}\}/g, networkStats(net)).replace(/\{\{line-list\}\}/g, lineList(net)) + afterHtml, toc});
	}

	// Write articles
	for (const {page, html, toc} of rendered) {
		writePage(page.title, layout({title: page.title, body: html, page, toc, kind: page.kind}));
	}

	// Categories
	const categories = new Map();
	for (const page of pages.values()) for (const c of page.categories) {
		if (!categories.has(c)) categories.set(c, []);
		categories.get(c).push(page);
	}
	for (const [c, members] of categories) {
		const list = members.sort((a, b) => a.title.localeCompare(b.title)).map(p => `<li><a href="${p.url}">${esc(p.title)}</a></li>`).join("");
		writePage("Category:" + c, layout({title: "Category:" + c, body: `<p>The following ${members.length} page${members.length === 1 ? " is" : "s are"} in this category.</p><ul class="columns">${list}</ul>`, kind: "special"}));
	}
	writePage("Special:Categories", layout({title: "Categories", kind: "special",
		body: `<ul class="columns">${[...categories.keys()].sort().map(c => `<li><a href="${urlOf("Category:" + c)}">${esc(c)}</a> (${categories.get(c).length})</li>`).join("")}</ul>`}));

	// Lists
	const allLines = [...net.lines.values()].sort((a, b) => String(a.number || a.name).localeCompare(String(b.number || b.name), undefined, {numeric: true}));
	writePage("List of lines", layout({title: "List of lines", kind: "list", page: findPage("List of lines"),
		body: `<p>All ${allLines.length} lines of the [[${config.networkPage}]].</p>`.replace(/\[\[(.+?)\]\]/g, (a, t) => wikiLinks(a)) +
			`<table class="wikitable sortable"><thead><tr><th>Line</th><th>Name</th><th>Type</th><th>From</th><th>To</th><th>Stations</th></tr></thead><tbody>` +
			allLines.map(l => {
				const r = [...l.routes].sort((a, b) => b.stations.length - a.stations.length)[0];
				const end = s => {
					const st = net.stations.get(`${l.dim}:${s.id}`);
					return st && st.page ? `<a href="${st.page.url}">${esc(st.page.title)}</a>` : esc(mainTitle(s.name));
				};
				return `<tr><td>${lineChip(l)}</td><td><a href="${l.page.url}">${esc(l.page.title)}</a></td><td>${typeLabel(l.type)}</td><td>${end(r.stations[0])}</td><td>${end(r.stations[r.stations.length - 1])}</td><td>${r.stations.length}</td></tr>`;
			}).join("") + `</tbody></table>`}));
	const allStations = [...net.stations.values()].sort((a, b) => a.page.title.localeCompare(b.page.title));
	writePage("List of stations", layout({title: "List of stations", kind: "list", page: findPage("List of stations"),
		body: `<p>All ${allStations.length} stations, sortable by any column.</p><table class="wikitable sortable"><thead><tr><th>Station</th><th>Other names</th><th>Lines</th><th>X</th><th>Z</th></tr></thead><tbody>` +
			allStations.map(s => `<tr><td><a href="${s.page.url}">${esc(s.page.title)}</a></td><td>${otherNames(s.name).map(esc).join(" / ")}</td><td>${[...s.lines].map(k => lineChip(net.lines.get(k))).join(" ")}</td><td>${s.x}</td><td>${s.z}</td></tr>`).join("") +
			`</tbody></table>`}));

	// Special pages
	const all = [...pages.values()].sort((a, b) => a.title.localeCompare(b.title));
	writePage("Special:AllPages", layout({title: "All pages", kind: "special", body: `<ul class="columns">${all.map(p => `<li><a href="${p.url}">${esc(p.title)}</a></li>`).join("")}</ul>`}));
	writePage("Special:Search", layout({title: "Search results", kind: "special", body: `<div id="search-results"><p>Loading…</p></div>`}));
	writePage("Special:Random", layout({title: "Random page", kind: "special", body: `<p id="random-msg">Taking you to a random page…</p>`}));

	// Main page -> /
	const home = findPage(config.mainPage);
	if (home) fs.copyFileSync(path.join(OUT, "wiki", slugOf(home.title) + ".html"), path.join(OUT, "index.html"));

	// Search index
	fs.writeFileSync(path.join(OUT, "search-index.json"), JSON.stringify(all.map(p => ({t: p.title, u: p.url, k: p.kind}))));
	fs.writeFileSync(path.join(OUT, "404.html"), layout({title: "Page not found", kind: "special",
		body: `<p>${esc(config.siteName)} does not have a page with this exact name.</p><p id="missing-create"></p>`}));
	console.log(`Built ${pages.size} articles (${net.stations.size} stations, ${net.lines.size} lines) + ${categories.size} categories`);
})().catch(e => {
	console.error(e);
	process.exit(1);
});

function networkStats(net) {
	const stations = net.stations.size, lines = net.lines.size;
	const ix = [...net.stations.values()].filter(s => s.lines.size > 1).length;
	return `<div class="stats"><div><b>${lines}</b><span>lines</span></div><div><b>${stations}</b><span>stations</span></div><div><b>${ix}</b><span>interchanges</span></div><div><b>${pages.size}</b><span>articles</span></div></div>`;
}
function lineList(net) {
	return `<div class="line-grid">${[...net.lines.values()].sort((a, b) => String(a.number || a.name).localeCompare(String(b.number || b.name), undefined, {numeric: true}))
		.map(l => `<a href="${l.page.url}">${lineChip(l, false)} ${esc(l.page.title)}</a>`).join("")}</div>`;
}
function writePage(title, html) {
	fs.writeFileSync(path.join(OUT, "wiki", slugOf(title) + ".html"), html);
}
