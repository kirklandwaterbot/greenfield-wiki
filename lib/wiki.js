// Transitica Wiki renderer: turns page sources + the Greenfield map snapshot into Wikipedia-style HTML.
"use strict";
// marked is an ES module: loaded once with import() (see loadMarked), then used synchronously
let marked = null;
async function loadMarked() {
	if (!marked) marked = (await import("marked")).marked;
	return marked;
}
const config = require("../wiki.config.json");

// ======================= small helpers =======================
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = c => "#" + ((Number(c) || 0) & 0xFFFFFF).toString(16).padStart(6, "0");
const lineHex = l => hex(l.colorOverride !== undefined ? l.colorOverride : l.color);

/** A route that runs out and back (A … Z … A) as one MTR route: just the way out (A … Z). Other routes as they are. */
function oneWay(stations) {
	const ids = stations.map(s => s.id);
	const n = ids.length;
	if (n < 3 || ids[0] !== ids[n - 1]) return stations;
	const same = (a, b) => a.length && b.length && [...new Set(a)].sort().join() === [...new Set(b)].sort().join();
	for (let t = 1; t < n - 1; t++) {
		if (ids[t] === ids[t + 1]) return same(ids.slice(0, t + 1), ids.slice(t + 1)) ? stations.slice(0, t + 1) : stations;
	}
	if (ids.join() === [...ids].reverse().join()) return stations.slice(0, Math.floor(n / 2) + 1);
	// out along a stem, round a loop and back along the stem: the stem once, then the loop back to where it starts
	let k = 0;
	while (k < n / 2 && ids[k] === ids[n - 1 - k]) k++;
	if (k >= 2 && n - k + 1 > k) {
		const out = stations.slice(0, n - k + 1);
		out.lasso = stations[k - 1];
		return out;
	}
	return stations;
}

/** Every stop a route makes, with the platform it uses and where the train goes from there:
 * {i, id, platform, toward (a stop on the route, or null), next, kind: "dep" | "arr" | "term" | "loop"}.
 * MTR routes are often one direction each, but some run out and back (A … Z … A) as one route. */
function routeVisits(r) {
	const st = r.stations || [];
	const ids = st.map(s => s.id);
	const n = ids.length;
	const circular = r.circularState && r.circularState !== "NONE";
	const reverses = j => j > 0 && j < n - 1 && (ids[j] === ids[j + 1] || ids[j - 1] === ids[j + 1]);
	const out = [];
	for (let i = 0; i < n; i++) {
		const platform = String(st[i].name || "").trim();
		const next = i + 1 < n ? st[i + 1] : circular ? st[0] : null;
		if (circular) { out.push({i, id: ids[i], platform, toward: null, next, kind: "loop"}); continue; }
		if (i === n - 1 || (i + 1 < n && ids[i + 1] === ids[i])) { out.push({i, id: ids[i], platform, toward: null, next: null, kind: "arr"}); continue; }
		if (i > 0 && ids[i - 1] === ids[i + 1]) { out.push({i, id: ids[i], platform, toward: null, next: null, kind: "term"}); continue; }
		let j = i + 1;
		while (j < n - 1 && !reverses(j)) j++;
		// out round a loop that comes back to where the route started: no single end to head for
		const turnedBack = ids.some((_, k) => k <= i && reverses(k));
		const toward = j === n - 1 && ids[n - 1] === ids[0] && n > 2 && !turnedBack ? null : st[j];
		out.push({i, id: ids[i], platform, toward, next, kind: "dep"});
	}
	return out;
}
/** platform names in a natural order: 1, 2, 10, A, B … */
const platSort = (a, b) => String(a).localeCompare(String(b), "en", {numeric: true, sensitivity: "base"});

/** "#RRGGBB" shown with a small colour swatch (infobox colour rows) */
const COPY_ICON = `<svg class="ic-copy" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="5.5" y="1.5" width="9" height="10.5" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="1.5" y="4.5" width="9" height="10.5" rx="1.8" fill="#fff" stroke="currentColor" stroke-width="1.5"/></svg>`;
// a colour in an infobox: its swatch, the hex code and a copy button (like the /tp command on station pages)
const colorCell = v => /^#[0-9a-f]{6}$/i.test(String(v).trim()) ? `<span class="tp"><span class="swatch" style="background:${String(v).trim()}"></span> <code class="tp-cmd">${String(v).trim().toUpperCase()}</code><button type="button" class="tp-copy" title="Copy the colour" aria-label="Copy the colour">${COPY_ICON}</button></span>` : null;
const textOn = c => {
	const v = (Number(c) || 0) & 0xFFFFFF;
	return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 > 0.6 ? "#000" : "#fff";
};
const cleanTitle = t => String(t || "").replace(/_/g, " ").replace(/[\/\\?#%<>"|*{}\[\]]+/g, "-").replace(/\s+/g, " ").trim();
const slugOf = title => cleanTitle(title).replace(/ /g, "_");
const urlOf = (title, query) => "/wiki/" + encodeURIComponent(slugOf(title)).replace(/%3A/gi, ":") + (query ? "?" + query : "");
const norm = title => slugOf(title).toLowerCase();
const nameParts = name => String(name || "").split("|").map(s => s.trim()).filter(Boolean);
const isLatin = s => /[A-Za-z]/.test(s) && !/[　-鿿가-힯]/.test(s);
const fmtDate = d => new Date(d).toLocaleDateString("en-GB", {day: "numeric", month: "long", year: "numeric", timeZone: "UTC"});
const fmtDateTime = d => {
	const x = new Date(d);
	return `${x.toISOString().slice(11, 16)}, ${fmtDate(x)}`;
};
const typeLabel = t => ({
	train_normal: "rapid transit", train_light_rail: "light rail", train_high_speed: "high-speed rail",
	boat_normal: "ferry", boat_light_rail: "water bus", boat_high_speed: "fast ferry",
	cable_car_normal: "cable car", airplane_normal: "air", bus_normal: "bus",
}[String(t || "").toLowerCase()] || "rail");
const mainTitle = name => {
	const parts = nameParts(name);
	return parts.length ? parts.find(isLatin) || parts[0] : "Unnamed";
};
const otherNames = name => {
	const main = mainTitle(name);
	return nameParts(name).filter(p => p !== main);
};
// airport stations: a name with "Airport" (not the cargo or fuel-farm stops) or "XYZ Terminal 1"; shown with a plane
const isAirport = name => nameParts(name).some(n => /\bairport\b|空港|공항|机场|機場|аэропорт/i.test(n) && !/fuel farm|cargo/i.test(n) || /^[A-Z]{2,4} Terminal \d+$/.test(n));
const PLANE = `<span class="airport" title="Airport station" aria-label="airport">✈</span>`;
const NAMESPACES = ["Help", "Category", "Template", "Project"];

/** Page title <-> source file */
function titleFromPath(rel) {
	const m = rel.match(/^pages\/(?:([^/]+)\/)?([^/]+)\.md$/);
	if (!m) return null;
	const [, dir, name] = m;
	if (dir && ["stations", "lines", "images"].includes(dir)) return null;
	const base = name.replace(/_/g, " ");
	return dir && NAMESPACES.includes(dir) ? `${dir}:${base}` : dir ? null : base;
}
function pathFromTitle(title) {
	const t = cleanTitle(title);
	const m = t.match(/^([A-Za-z]+):(.+)$/);
	if (m && NAMESPACES.includes(m[1])) return `pages/${m[1]}/${slugOf(m[2])}.md`;
	return `pages/${slugOf(t)}.md`;
}

// Minimal YAML front matter: key: value | key: [a, b] | key: then indented "- item" or "sub: value"
function parseFrontMatter(text) {
	const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!m) return {meta: {}, body: String(text)};
	const meta = {};
	let current = null;
	const unquote = v => v.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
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
	return {meta, body: String(text).slice(m[0].length)};
}

// ======================= sections (for [edit] links) =======================
/** Split source into [header, section0(lead), section1, ...] by ## / ### headings outside code fences. */
function splitSections(text) {
	const fm = String(text).match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
	const header = fm ? fm[0] : "";
	const body = String(text).slice(header.length);
	const lines = body.split("\n");
	const sections = [[]];
	let inFence = false;
	for (const line of lines) {
		if (/^```/.test(line.trim())) inFence = !inFence;
		if (!inFence && /^#{2,3}\s/.test(line)) sections.push([]);
		sections[sections.length - 1].push(line);
	}
	return {header, sections: sections.map(s => s.join("\n"))};
}
function getSection(text, n) {
	const {sections} = splitSections(text);
	return n >= 0 && n < sections.length ? sections[n] : null;
}
function replaceSection(text, n, newText) {
	const {header, sections} = splitSections(text);
	if (n < 0 || n >= sections.length) return null;
	// keep one blank line before the next heading (unless this is the last section)
	sections[n] = newText.replace(/\n+$/, "") + (n < sections.length - 1 ? "\n" : "");
	return header + sections.join("\n");
}

// ======================= map network =======================
function buildNetwork(dims) {
	const stations = new Map();
	const lines = new Map();
	const tracksByDim = new Map(), trackLinesByDim = new Map();
	const freeTrackByRoute = new Map(); // route id -> [{at: [x, y, z], alts: [[x, y, z, name], ...]}]
	for (const {index, data, accessible, tracks, trackLines, freeTrack} of dims) {
		for (const [routeId, at, alts] of Array.isArray(freeTrack) ? freeTrack : []) {
			const k = String(routeId).toUpperCase();
			if (!freeTrackByRoute.has(k)) freeTrackByRoute.set(k, []);
			freeTrackByRoute.get(k).push({at, alts});
		}
		if (Array.isArray(tracks)) tracksByDim.set(index, tracks);
		if (Array.isArray(trackLines)) trackLinesByDim.set(index, trackLines);
		const lifts = Array.isArray(accessible) ? new Set(accessible.map(id => String(id).toUpperCase())) : null;
		const dimName = (data.dimensions && data.dimensions[index]) || `dimension ${index}`;
		const info = new Map((data.stations || []).map(s => [s.id, s]));
		const seen = new Set();
		for (const r of data.routes || []) {
			if (r.hidden || !r.stations || r.stations.length < 2) continue;
			const ids = r.stations.map(s => s.id);
			const k = `${r.name}\u0000${r.color}\u0000`;
			const lineKey = `${index}:${r.name}:${r.color}`;
			if (seen.has(k + ids.join(","))) continue;
			if (seen.has(k + [...ids].reverse().join(","))) {
				// the same stops the other way round: not drawn again, but it means the line runs both ways
				if (lines.has(lineKey)) lines.get(lineKey).reverseRoutes.push(r);
				continue;
			}
			seen.add(k + ids.join(","));
			if (!lines.has(lineKey)) lines.set(lineKey, {key: lineKey, dim: index, dimName, name: r.name, number: r.number, color: r.color, type: r.type, routes: [], reverseRoutes: []});
			lines.get(lineKey).routes.push(r);
			for (const s of r.stations) {
				const sKey = `${index}:${s.id}`;
				if (!stations.has(sKey)) {
					const si = info.get(s.id) || {};
					stations.set(sKey, {key: sKey, id: s.id, dim: index, dimName, name: si.name || s.name, zone: si.zone1 || 0, zones: [si.zone1 || 0, si.zone2 || 0, si.zone3 || 0], platforms: new Set(), lines: new Set(), xs: [], zs: [], ys: [], lift: lifts ? lifts.has(String(s.id).toUpperCase()) : null, connections: Array.isArray(si.connections) ? si.connections.map(String) : []});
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
	// an express service only counts at its stops inside the stretch where it actually runs express
	// (from the last stop before its first skipped station to the first stop after its last one)
	for (const e of lines.values()) {
		const m = /^(.*?)\s+Express$/i.exec(String(e.name).split("|")[0].trim());
		if (!m) continue;
		const local = [...lines.values()].find(l => l !== e && l.dim === e.dim && String(l.name).split("|")[0].trim().toLowerCase() === m[1].toLowerCase());
		if (!local) continue;
		const served = new Set(e.routes.flatMap(r => r.stations.map(s => s.id)));
		const order = oneWay([...local.routes].sort((a, b) => b.stations.length - a.stations.length)[0].stations).map(s => s.id);
		let from = -1, to = -1, prev = -1;
		order.forEach((id, i) => {
			if (!served.has(id)) return;
			if (prev >= 0 && i - prev > 1) {
				if (from < 0) from = prev;
				to = i;
			}
			prev = i;
		});
		e.expressSection = new Set(from >= 0 ? order.slice(from, to + 1).filter(id => served.has(id)) : []);
		e.localKey = local.key;
		for (const st of stations.values()) {
			if (st.dim === e.dim && st.lines.has(e.key) && !e.expressSection.has(st.id)) st.lines.delete(e.key);
		}
	}
	// an express line always comes straight after its local line wherever a station's lines are listed
	for (const st of stations.values()) {
		const keys = [...st.lines];
		const isExpressHere = k => { const l = lines.get(k); return l && l.localKey && st.lines.has(l.localKey); };
		const ordered = [];
		for (const k of keys) {
			if (isExpressHere(k)) continue;
			ordered.push(k);
			for (const e of keys) if (isExpressHere(e) && lines.get(e).localKey === k) ordered.push(e);
		}
		st.lines = new Set(ordered);
	}
	const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0;
	for (const st of stations.values()) {
		st.x = avg(st.xs);
		st.y = avg(st.ys);
		st.z = avg(st.zs);
	}
	return {stations, lines, tracksByDim, trackLinesByDim, freeTrackByRoute};
}

// ======================= the wiki =======================
function createWiki({files, dims, user, canEdit}) {
	const pages = new Map();
	const find = title => pages.get(norm(title));
	const addPage = page => {
		let title = page.title;
		let n = 2;
		while (pages.has(norm(title))) title = `${page.title} (${n++})`;
		page.title = title;
		page.url = urlOf(title);
		page.categories = page.categories || new Set();
		pages.set(norm(title), page);
		return page;
	};
	const text = rel => files.has(rel) ? files.get(rel).toString("utf8") : null;

	// 1) your articles
	for (const rel of files.keys()) {
		const title = titleFromPath(rel);
		if (!title) continue;
		const src = text(rel);
		const {meta, body} = parseFrontMatter(src);
		const page = addPage({title, kind: "manual", file: rel, meta, body, source: src, categories: new Set([].concat(meta.categories || []))});
		for (const m of body.matchAll(/\[\[\s*Category:\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/gi)) page.categories.add(m[1]);
	}

	// 2) station + line articles from the map
	const net = buildNetwork(dims);
	for (const line of net.lines.values()) {
		const base = mainTitle(line.name);
		const title = /line|線|綫|线/i.test(base) ? base : `${base} line`;
		line.page = addPage({title, kind: "line", line, categories: new Set(["Lines", `${typeLabel(line.type)} lines`.replace(/^\w/, c => c.toUpperCase())])});
	}
	const byTitle = new Map();
	for (const st of net.stations.values()) {
		const t = mainTitle(st.name);
		if (!byTitle.has(t)) byTitle.set(t, []);
		byTitle.get(t).push(st);
	}
	for (const [t, list] of byTitle) {
		for (const st of list) {
			let title = t;
			if (find(title) || list.length > 1) {
				const dimShort = String(st.dimName).replace(/^.*[\/:]/, "").replace(/_/g, " ");
				title = list.length > 1 && new Set(list.map(s => s.dim)).size > 1 ? `${t} (${dimShort})` : `${t} station`;
			}
			st.page = addPage({title, kind: "station", station: st, categories: new Set(["Stations"].concat(isAirport(st.name) ? ["Airport stations"] : []))});
			for (const lk of st.lines) st.page.categories.add(`${mainTitle(net.lines.get(lk).name)} stations`);
		}
	}
	// overlays: extra text written for station/line pages
	for (const p of pages.values()) {
		if (p.kind !== "station" && p.kind !== "line") continue;
		p.file = `pages/${p.kind === "station" ? "stations" : "lines"}/${slugOf(p.title)}.md`;
		const src = text(p.file);
		if (src !== null) {
			const {meta, body} = parseFrontMatter(src);
			p.source = src;
			p.body = body;
			p.meta = meta;
			if (p.kind === "line" && /^#?[0-9a-f]{6}$/i.test(String(meta.color || ""))) p.line.colorOverride = parseInt(String(meta.color).replace("#", ""), 16);
			[].concat(meta.categories || []).forEach(c => p.categories.add(c));
			for (const m of body.matchAll(/\[\[\s*Category:\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/gi)) p.categories.add(m[1]);
		}
	}
	for (const t of ["List of lines", "List of stations"]) if (!find(t)) addPage({title: t, kind: "list", categories: new Set(["Lists"])});
	// express corridors: pairs of lines where one runs express past stations the other serves (pages/data/express-corridors.json)
	let corridors = [];
	try {
		corridors = JSON.parse(text("pages/data/express-corridors.json") || "[]");
	} catch (e) {
		corridors = [];
	}
	// express sections stated outright: {line, local, from, to} - the line runs express over that whole stretch
	// (pages/data/express-sections.json), skipping every stop of the local line between the stations both serve
	// which side of its track each platform is on, read from the platform blocks in the world (pages/data/platform-sides.json):
	// "x,y,z" of the platform's middle -> [normal x, normal z, platform blocks on the normal's side, on the other side]
	// counties (pages/data/counties.json): Greenfield's counties and the stations in each
	let counties = {city: "Greenfield", counties: []};
	try {
		counties = JSON.parse(text("pages/data/counties.json") || "{}");
		counties.counties = counties.counties || [];
	} catch (e) {
		counties = {city: "Greenfield", counties: []};
	}
	const countyByStation = new Map();
	for (const c of counties.counties) for (const n of c.stations || []) countyByStation.set(String(n).toLowerCase(), c.name);
	const countyOf = name => countyByStation.get(mainTitle(name).toLowerCase()) || null;
	const countyLink = c => `<a href="${urlOf(counties.city || "Greenfield")}#${encodeURIComponent(slugOf(c))}">${esc(c)}</a>`;
	// fare zones (pages/data/fare-zones.json): rectangles that tile the map, one zone per small city and several for big ones
	let fareZones = {zones: [], rects: []};
	try {
		fareZones = JSON.parse(text("pages/data/fare-zones.json") || "{}");
		fareZones.zones = fareZones.zones || [];
		fareZones.rects = fareZones.rects || [];
	} catch (e) {
		fareZones = {zones: [], rects: []};
	}
	const fareZoneIndexAt = (dimName, x, z) => {
		if (!fareZones.rects.length || !String(dimName || "").toLowerCase().includes(fareZones.dim || "overworld")) return -1;
		let best = null, bestD = Infinity;
		for (const r of fareZones.rects) {
			const dx = Math.max(r[0] - x, 0, x - r[2]), dz = Math.max(r[1] - z, 0, z - r[3]), d = dx * dx + dz * dz;
			if (d < bestD) { bestD = d; best = r; if (!d) break; }
		}
		return best && fareZones.zones[best[4]] ? best[4] : -1;
	};
	// a station's fare zone: the zone whose fare numbers it has in the game, otherwise the zone it stands in
	const stationZoneIndex = st => {
		if (st.zones && st.zones.some(Boolean)) {
			const i = fareZones.zones.findIndex(z => z.fare && z.fare[0] === st.zones[0] && z.fare[1] === st.zones[1] && z.fare[2] === st.zones[2]);
			if (i >= 0) return i;
		}
		return fareZoneIndexAt(st.dimName, st.x, st.z);
	};
	const zoneAnchor = name => "zone-" + String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
	const zoneFare = (a, b) => 2 + [0, 1, 2].reduce((t, k) => t + Math.abs((a.fare || [0, 0, 0])[k] - (b.fare || [0, 0, 0])[k]), 0);
	let platformSides = {};
	try {
		platformSides = JSON.parse(text("pages/data/platform-sides.json") || "{}");
	} catch (e) {
		platformSides = {};
	}
	const sideOf = (x, y, z) => {
		for (const dx of [0, -1, 1]) for (const dz of [0, -1, 1]) for (const dy of [0, -1, 1]) {
			const v = platformSides[`${Math.round(x) + dx},${Math.round(y) + dy},${Math.round(z) + dz}`];
			if (v) return v;
		}
		return null;
	};
	let expressSections = [];
	try {
		expressSections = JSON.parse(text("pages/data/express-sections.json") || "[]");
	} catch (e) {
		expressSections = [];
	}

	const categories = new Map();
	for (const page of pages.values()) for (const c of page.categories) {
		if (!categories.has(c)) categories.set(c, []);
		categories.get(c).push(page);
	}

	// ----------------------- links -----------------------
	function wikiLinks(str) {
		return String(str).replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (all, target, label) => {
			target = target.trim();
			if (/^category:/i.test(target)) return "";
			const found = find(target) || (/^category:/i.test(target) ? null : null);
			const t = label || target;
			if (/^:category:/i.test(target)) {
				const c = target.replace(/^:category:\s*/i, "");
				return `<a href="${urlOf("Category:" + c)}">${esc(label || "Category:" + c)}</a>`;
			}
			return found
				? `<a href="${found.url}" title="${esc(found.title)}">${esc(t)}</a>`
				: `<a href="${urlOf(target, "action=edit&redlink=1")}" class="new" title="${esc(target)} (page does not exist)">${esc(t)}</a>`;
		});
	}

	function renderMarkdown(src, {sectionLinksFor} = {}) {
		const text = String(src).split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => i % 2 === 1 ? part :
			wikiLinks(part.replace(/'''(.+?)'''/g, "<b>$1</b>").replace(/''(.+?)''/g, "<i>$1</i>"))).join("");
		let html = marked.parse(text, {gfm: true});
		const toc = [];
		let section = 0;
		html = html.replace(/<h([23])>(.*?)<\/h\1>/g, (all, level, inner) => {
			section++;
			const plain = inner.replace(/<[^>]+>/g, "");
			const id = slugOf(plain).replace(/[^\wÀ-￿:.-]/g, "");
			toc.push({level: Number(level), text: plain, id});
			const edit = sectionLinksFor ? `<span class="mw-editsection">[<a href="${urlOf(sectionLinksFor, "action=edit&section=" + section)}" title="Edit section: ${esc(plain)}">edit</a>]</span>` : "";
			return `<h${level} id="${esc(id)}"><span class="mw-headline">${inner}</span>${edit}</h${level}>`;
		});
		return {html, toc};
	}

	function tocHtml(toc) {
		if (toc.length < 3) return "";
		let n2 = 0, n3 = 0;
		return `<div class="toc"><div class="toc-title">Contents</div><ul>${toc.map(t => {
			if (t.level === 2) {
				n2++;
				n3 = 0;
				return `<li class="l2"><a href="#${esc(t.id)}"><span class="num">${n2}</span> ${esc(t.text)}</a></li>`;
			}
			n3++;
			return `<li class="l3"><a href="#${esc(t.id)}"><span class="num">${n2}.${n3}</span> ${esc(t.text)}</a></li>`;
		}).join("")}</ul></div>`;
	}

	// ----------------------- infobox pieces -----------------------
	// route bullets (pages/images/bullet-<line>.svg or .png, e.g. bullet-blue.svg, bullet-chi.svg for "Chi (χ)")
	const bulletKey = name => String(name || "").replace(/\s+line(\s*\(route profile\))?$/i, "").replace(/\s*\(.*$/, "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	const bulletFile = name => {
		const key = bulletKey(name);
		if (!key) return null;
		if (files.has(`pages/images/bullet-${key}.svg`)) return `bullet-${key}.svg`;
		return files.has(`pages/images/bullet-${key}.png`) ? `bullet-${key}.png` : null;
	};
	const bulletImg = (name, alt, cls = "ib-bullet") => {
		const file = bulletFile(name);
		return file ? `<img class="${cls}" src="/images/${file}" alt="${esc(alt)}" loading="lazy">` : "";
	};
	const lineChip = (line, link = true) => {
		const label = line.number || mainTitle(line.name);
		const img = bulletImg(mainTitle(line.name), label, "chip-img");
		const chip = img || `<span class="chip" style="background:${lineHex(line)};color:${textOn(line.colorOverride !== undefined ? line.colorOverride : line.color)}">${esc(label)}</span>`;
		return link && line.page ? `<a href="${line.page.url}" title="${esc(line.page.title)}" class="chip-link">${chip}</a>` : chip;
	};
	const infobox = (title, color, rows, subtitle) =>
		`<table class="infobox"><tr><th colspan="2" class="ib-title"${color != null ? ` style="background:${hex(color)};color:${textOn(color)}"` : ""}>${esc(title)}</th></tr>` +
		(subtitle ? `<tr><td colspan="2" class="ib-sub">${subtitle}</td></tr>` : "") +
		rows.filter(r => r && r[1] !== undefined && r[1] !== null && r[1] !== "").map(([k, v]) => k === null ? `<tr><td colspan="2" class="ib-section">${v}</td></tr>` : k === false ? `<tr><td colspan="2" class="ib-logo">${v}</td></tr>` : `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join("") + `</table>`;
	const stLinkFor = (dim) => s => {
		const st = net.stations.get(`${dim}:${s.id}`);
		const name = st ? st.name : s.name;
		return (st && st.page ? `[[${st.page.title}]]` : esc(mainTitle(s.name))) + (isAirport(name) ? " " + PLANE : "");
	};

	// in-game platform photos, taken by the hidden station photographer (pages/images/station_<id>.jpg)
	let stationPhotos = null;
	const photoOf = st => {
		if (stationPhotos === null) {
			try {
				stationPhotos = JSON.parse(text("pages/data/station-photos.json") || "{}");
			} catch (e) {
				stationPhotos = {};
			}
		}
		const file = `station_${st.id}.jpg`;
		if (!files.has(`pages/images/${file}`)) return null;
		const info = stationPhotos[st.id] || {};
		const when = info.taken ? fmtDate(info.taken) : "";
		const platform = info.platform ? `Platform ${esc(String(info.platform).split("|")[0])}` : "A platform";
		return `<img src="/images/${file}" alt="${esc(mainTitle(st.name))} station platform" loading="lazy"><div class="ib-caption">${platform}${when ? `, photographed in the game on ${when}` : ""}</div>`;
	};

	// ---------------- track layout (a schematic like Wikipedia's New York City Subway station boxes)
	const trackGrids = new Map(); // dim -> {cell, grid: Map("cx,cz" -> [track index]), tracks: [{flags, y, lines, pts}]}
	const trackGridFor = dim => {
		if (trackGrids.has(dim)) return trackGrids.get(dim);
		const raw = net.tracksByDim && net.tracksByDim.get(dim);
		let out = null;
		if (raw) {
			const CELL = 64, grid = new Map(), tracks = [];
			raw.forEach(([flags, y, lineIdx, c]) => {
				if (!c || c.length < 4) return;
				// the track map stores half-block steps
				const pts = [[c[0] / 2, c[1] / 2]];
				let x = c[0], z = c[1];
				for (let i = 2; i + 1 < c.length; i += 2) { x += c[i]; z += c[i + 1]; pts.push([x / 2, z / 2]); }
				const id = tracks.length;
				tracks.push({flags, y: Array.isArray(y) ? y : [y], lines: lineIdx, pts});
				const seen = new Set();
				for (let i = 0; i < pts.length; i++) {
					const [ax, az] = pts[i], [bx, bz] = pts[Math.min(i + 1, pts.length - 1)];
					for (let gx = Math.floor(Math.min(ax, bx) / CELL); gx <= Math.floor(Math.max(ax, bx) / CELL); gx++)
						for (let gz = Math.floor(Math.min(az, bz) / CELL); gz <= Math.floor(Math.max(az, bz) / CELL); gz++) {
							const k = gx + "," + gz;
							if (seen.has(k)) continue;
							seen.add(k);
							if (!grid.has(k)) grid.set(k, []);
							grid.get(k).push(id);
						}
				}
			});
			out = {CELL, grid, tracks};
		}
		trackGrids.set(dim, out);
		return out;
	};
	const trackY = (t, i) => t.y.length <= 1 ? (t.y[0] || 0) : t.y[Math.round(i / Math.max(1, t.pts.length - 1) * (t.y.length - 1))];

	function trackLayoutHtml(st) {
		const G = trackGridFor(st.dim);
		if (!G) return "";
		const link = stLinkFor(st.dim);
		const lines = [...st.lines].map(k => net.lines.get(k));
		// every stop at this station: platform middle, name, which way the train goes next, and the stations either side
		const visits = [];
		for (const l of lines) for (const r of [...l.routes, ...l.reverseRoutes]) {
			const vs = routeVisits(r);
			for (const v of vs) {
				if (v.id !== st.id) continue;
				const s = r.stations[v.i];
				visits.push({x: s.x, y: s.y, z: s.z, name: v.platform, prev: v.i > 0 ? r.stations[v.i - 1] : null, next: v.next, line: l});
				// free track: the other platforms this route's trains may use here, drawn as platforms of the line too
				for (const g of (net.freeTrackByRoute && net.freeTrackByRoute.get(String(r.id || "").toUpperCase())) || []) {
					if (Math.abs(g.at[0] - s.x) > 1 || Math.abs(g.at[1] - s.y) > 1 || Math.abs(g.at[2] - s.z) > 1) continue;
					for (const a of g.alts) if (!visits.some(o => o.x === a[0] && o.y === a[1] && o.z === a[2] && o.line === l)) visits.push({x: a[0], y: a[1], z: a[2], name: String(a[3]).trim(), prev: v.i > 0 ? r.stations[v.i - 1] : null, next: v.next, line: l, alt: true});
				}
			}
		}
		if (!visits.length) return "";
		// levels: platforms within 3 blocks of height share one
		const ys = [...new Set(visits.map(v => v.y))].sort((a, b) => b - a);
		const levels = [];
		for (const y of ys) {
			const L = levels.find(L => Math.abs(L.y - y) <= 3);
			if (L) L.ys.push(y); else levels.push({y, ys: [y]});
		}
		const near = (cx, cz, r) => {
			const out = new Set();
			for (let gx = Math.floor((cx - r) / G.CELL); gx <= Math.floor((cx + r) / G.CELL); gx++)
				for (let gz = Math.floor((cz - r) / G.CELL); gz <= Math.floor((cz + r) / G.CELL); gz++)
					for (const id of G.grid.get(gx + "," + gz) || []) out.add(id);
			return [...out].map(id => G.tracks[id]);
		};
		// a level whose platforms point different ways (an east-west pair beside north-south ones) gets one drawing per
		// direction, since a drawing has one axis
		{
			const dirOf = v => {
				let best = null;
				for (const t of near(v.x, v.z, 8)) {
					if (!(t.flags & 1)) continue;
					for (let i = 0; i + 1 < t.pts.length; i++) {
						const [x0, z0] = t.pts[i], [x1, z1] = t.pts[i + 1];
						const dx = x1 - x0, dz = z1 - z0, len2 = dx * dx + dz * dz || 1;
						const k = Math.max(0, Math.min(1, ((v.x - x0) * dx + (v.z - z0) * dz) / len2));
						const d = Math.hypot(x0 + k * dx - v.x, z0 + k * dz - v.z);
						if (Math.abs(trackY(t, i) - v.y) <= 2 && (!best || d < best.d)) best = {d, a: ((Math.atan2(dz, dx) * 180 / Math.PI) % 180 + 180) % 180};
					}
				}
				return best && best.d < 3 ? best.a : null;
			};
			const split = [];
			for (const L of levels) {
				const vis = visits.filter(v => L.ys.includes(v.y));
				const groups = [];
				const loose = [];
				for (const v of vis) {
					const a = dirOf(v);
					if (a === null) { loose.push(v); continue; }
					const diff = g => { const d = Math.abs(g.a - a); return Math.min(d, 180 - d); };
					const g = groups.find(g => diff(g) <= 25);
					if (g) g.vis.push(v); else groups.push({a, vis: [v]});
				}
				if (!groups.length) { split.push(L); continue; }
				groups.sort((a, b) => b.vis.length - a.vis.length);
				groups[0].vis.push(...loose);
				// and platforms far apart (another part of the station) get a drawing of their own
				const parts = [];
				for (const g of groups) {
					const ca = Math.cos(g.a * Math.PI / 180), sa = Math.sin(g.a * Math.PI / 180);
					// close enough: side by side within 40 blocks, and within 300 along the tracks (staggered platforms)
					const close = (p, q) => { const dx = q.x - p.x, dz = q.z - p.z; return Math.abs(-dx * sa + dz * ca) <= 40 && Math.abs(dx * ca + dz * sa) <= 300; };
					const left = [...g.vis];
					while (left.length) {
						const part = [left.shift()];
						for (let grown = true; grown;) {
							grown = false;
							for (let i = left.length - 1; i >= 0; i--) if (part.some(p => close(p, left[i]))) { part.push(left.splice(i, 1)[0]); grown = true; }
						}
						parts.push(part);
					}
				}
				if (parts.length <= 1) { split.push(L); continue; }
				for (const vis of parts) split.push({y: L.y, ys: L.ys, vis});
			}
			levels.splice(0, levels.length, ...split);
		}
		const LINE = "#003399", PLAT = "#a2a9b1", GAP = 15, PAD = 14;
		// each track in the colours of the lines that use it (the colours of their bullets)
		const tlNames = (net.trackLinesByDim && net.trackLinesByDim.get(st.dim)) || [];
		const byName = new Map();
		for (const l of net.lines.values()) if (l.dim === st.dim) byName.set(mainTitle(l.name).toLowerCase(), l);
		const colorOfTrackLine = i => {
			const e = tlNames[i];
			if (!e) return null;
			const l = byName.get(mainTitle(e[0]).toLowerCase());
			return l ? lineHex(l) : hex(e[1]);
		};
		const lumOf = c => {
			const v = parseInt(String(c).replace("#", ""), 16) || 0;
			const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
			return 0.2126 * f((v >> 16) & 255) + 0.7152 * f((v >> 8) & 255) + 0.0722 * f(v & 255);
		};
		const colorsOf = t => {
			const cs = [];
			for (const l of t.stopLines) { const c = lineHex(l); if (!cs.includes(c)) cs.push(c); }
			for (const i of t.lines) { const c = colorOfTrackLine(i < 0 ? -i - 1 : i); if (c && !cs.includes(c)) cs.push(c); }
			return cs.length ? cs.slice(0, 4) : [LINE];
		};
		let anyFree = false, anyPale = false, anySiding = false, anySwitch = false;
		let compassAxis = null;
		const out = [];
		// one drawing per level: every platform of the level, staggered ones at their real places along the station
		for (const L of levels) {
			const vis = L.vis || visits.filter(v => L.ys.includes(v.y));
			if (!vis.length) continue;
			const cx = vis.reduce((a, v) => a + v.x, 0) / vis.length, cz = vis.reduce((a, v) => a + v.z, 0) / vis.length;
			const cand = near(cx, cz, 260).filter(t => t.pts.some((p, i) => Math.abs(trackY(t, i) - L.y) <= 3));
			// the platform tracks' direction gives the station's axis
			let ax = 0, az = 0;
			const platRail = new Map(); // visit -> the platform track it stops on
			for (const v of vis) {
				let best = null;
				for (const t of cand) {
					if (!(t.flags & 1)) continue;
					for (let i = 0; i + 1 < t.pts.length; i++) {
						const [x0, z0] = t.pts[i], [x1, z1] = t.pts[i + 1];
						const dx = x1 - x0, dz = z1 - z0, len2 = dx * dx + dz * dz || 1;
						const k = Math.max(0, Math.min(1, ((v.x - x0) * dx + (v.z - z0) * dz) / len2));
						const d = Math.hypot(x0 + k * dx - v.x, z0 + k * dz - v.z);
						if (Math.abs(trackY(t, i) - v.y) <= 2 && (!best || d < best.d)) best = {d, dx, dz, t};
					}
				}
				if (best && best.d < 3) {
					platRail.set(v, best.t);
					const n = Math.hypot(best.dx, best.dz) || 1;
					let ux = best.dx / n, uz = best.dz / n;
					if (ax * ux + az * uz < 0) { ux = -ux; uz = -uz; }
					ax += ux; az += uz;
				}
			}
			if (!ax && !az) continue;
			const n0 = Math.hypot(ax, az); ax /= n0; az /= n0;
			// "down" the diagram: south for a north-south station, east for an east-west one
			if (Math.abs(az) >= Math.abs(ax) ? az < 0 : ax < 0) { ax = -ax; az = -az; }
			const rx = az, rz = -ax;
			compassAxis = compassAxis || {ax, az};
			const blockAxis = {ax, az};
			const along = (x, z) => (x - cx) * ax + (z - cz) * az, across = (x, z) => (x - cx) * rx + (z - cz) * rz;
			// where each platform starts and ends along the station
			const extentOf = v => {
				const t = platRail.get(v), s = along(v.x, v.z);
				if (!t) return [s - 30, s + 30];
				let a = Infinity, b = -Infinity;
				for (const [x, z] of t.pts) {
					const sp = along(x, z);
					if (Math.abs(sp - s) > 160 || Math.abs(across(x, z) - across(v.x, v.z)) > 3) continue;
					a = Math.min(a, sp); b = Math.max(b, sp);
				}
				if (!(a < b)) return [s - 30, s + 30];
				if (b - a < 24) {
					const mid = (a + b) / 2;
					return [mid - 12, mid + 12];
				}
				return [a, b];
			};
			// physical tracks: pieces joined end to end where nothing else meets them (no switch) are one track, however
			// much it bends (tracks bow out round an island platform, so it sits at a different place at each platform)
			const chainOf = new Map(), crossovers = new Set(), endCount = new Map();
			const endKeyOf = ([x, z]) => Math.round(x * 2) + "," + Math.round(z * 2);
			{
				const k2 = ([x, z]) => Math.round(x * 2) + "," + Math.round(z * 2);
				const ends = new Map();
				for (const t of cand) for (const p of [t.pts[0], t.pts[t.pts.length - 1]]) {
					const k = k2(p);
					if (!ends.has(k)) ends.set(k, []);
					ends.get(k).push(t);
				}
				for (const [k, list] of ends) endCount.set(k, list.length);
				const parent = new Map(cand.map(t => [t, t]));
				const root = t => { while (parent.get(t) !== t) { parent.set(t, parent.get(parent.get(t))); t = parent.get(t); } return t; };
				for (const list of ends.values()) if (list.length === 2 && list[0] !== list[1]) parent.set(root(list[0]), root(list[1]));
				for (const t of cand) chainOf.set(t, root(t));
				// a crossover: a piece between two switches that moves across the station on the way (not a track of its own,
				// even where a probe line happens to cut it)
				// at a switch the two pieces most nearly in line are the through track; any other piece is the branch
				const away = (t, atStart) => {
					const n = t.pts.length - 1, [x0, z0] = atStart ? t.pts[0] : t.pts[n], [x1, z1] = atStart ? t.pts[1] : t.pts[n - 1];
					const l = Math.hypot(x1 - x0, z1 - z0) || 1;
					return [(x1 - x0) / l, (z1 - z0) / l];
				};
				const isBranchAt = (t, atStart) => {
					const key = k2(atStart ? t.pts[0] : t.pts[t.pts.length - 1]);
					const here = [];
					for (const o of cand) {
						if (k2(o.pts[0]) === key) here.push({o, d: away(o, true)});
						if (k2(o.pts[o.pts.length - 1]) === key) here.push({o, d: away(o, false)});
					}
					if (here.length < 3) return false;
					let best = null;
					for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
						const dot = here[i].d[0] * here[j].d[0] + here[i].d[1] * here[j].d[1];
						if (!best || dot < best.dot) best = {dot, a: here[i].o, b: here[j].o};
					}
					return best.a !== t && best.b !== t;
				};
				for (const t of cand) {
					if (t.flags & 1 || t.pts.length < 2) continue;
					const a = t.pts[0], b = t.pts[t.pts.length - 1];
					if (Math.abs(across(a[0], a[1]) - across(b[0], b[1])) >= 2 && isBranchAt(t, true) && isBranchAt(t, false)) crossovers.add(t);
				}
			}
			// tracks crossing lines across the station, at the middle of each platform
			const probes = [...new Set([0, ...vis.map(v => Math.round(along(v.x, v.z)))])];
			// a ramp exported with one height (its average) really climbs between the heights of the track at its two
			// ends; without this a long ramp up to another level shows up as a track on the level in between
			const ptKey = ([x, z]) => Math.round(x * 2) + "," + Math.round(z * 2);
			const endYCache = new Map();
			const endY = (t, p) => {
				const key = ptKey(p);
				if (!endYCache.has(key)) {
					const ys = [];
					for (const o of near(p[0], p[1], 1)) {
						const n = o.pts.length - 1;
						if (ptKey(o.pts[0]) === key) ys.push({o, y: o.y[0]});
						if (ptKey(o.pts[n]) === key) ys.push({o, y: o.y[o.y.length - 1]});
					}
					endYCache.set(key, ys);
				}
				// the piece it carries on into: of the others ending here, the one closest in height (several meet at a
				// switch, some maybe on another level)
				let best = null;
				for (const q of endYCache.get(key)) if (q.o !== t && (best === null || Math.abs(q.y - t.y[0]) < Math.abs(best - t.y[0]))) best = q.y;
				return best;
			};
			const yAt = (t, i, k) => {
				const n = t.pts.length - 1, f = (i + k) / Math.max(1, n);
				if (t.y.length > 1) return t.y[0] + (t.y[t.y.length - 1] - t.y[0]) * f;
				const y0 = endY(t, t.pts[0]), y1 = endY(t, t.pts[n]), y = t.y[0];
				// only a piece whose height lies between the heights it joins at either end is a ramp (a flat platform
				// that a ramp starts from keeps its height)
				if (y0 === null || y1 === null || Math.abs(y1 - y0) < 2 || y < Math.min(y0, y1) + 1 || y > Math.max(y0, y1) - 1) return y;
				return y0 + (y1 - y0) * f;
			};
			const found = [];
			for (let pi = 0; pi < probes.length; pi++) for (const t of cand) {
				if (crossovers.has(t)) continue;
				const s = probes[pi];
				for (let i = 0; i + 1 < t.pts.length; i++) {
					const [x0, z0] = t.pts[i], [x1, z1] = t.pts[i + 1];
					const s0 = along(x0, z0) - s, s1 = along(x1, z1) - s;
					if (s0 * s1 > 0 || s0 === s1) continue;
					const k = s0 / (s0 - s1);
					const u = across(x0 + k * (x1 - x0), z0 + k * (z1 - z0)), y = yAt(t, i, k);
					if (Math.abs(u) > 45 || Math.abs(y - L.y) > 3) continue;
					// along the station, not across it (a crossover cut at a slant is not a track of its own)
					const dl = Math.abs(along(x1, z1) - along(x0, z0)), dc = Math.abs(across(x1, z1) - across(x0, z0));
					if (dc > dl * 0.6) continue;
					const ls = t.lines || [];
					found.push({u, y, probe: pi, piece: t, chain: chainOf.get(t), platform: !!(t.flags & 1), siding: !!(t.flags & 2), lines: ls, free: ls.length > 0 && ls.every(q => q < 0), unused: ls.length === 0});
				}
			}
			// one entry per physical track (its middle place across the station), then tracks drawn on top of each other merged
			const byChain = new Map();
			for (const f of found) {
				if (!byChain.has(f.chain)) byChain.set(f.chain, []);
				byChain.get(f.chain).push(f);
			}
			// a chain that crosses one probe twice is more than one track (two tracks joined round a loop, say): split it
			// by order across the station at each probe
			const groups = [];
			for (const list of byChain.values()) {
				const perProbe = new Map();
				for (const f of list) {
					if (!perProbe.has(f.probe)) perProbe.set(f.probe, []);
					perProbe.get(f.probe).push(f);
				}
				// crossings at one probe closer than 1.5 are the same track twice (a piece end on the probe line)
				for (const [pr, fs] of perProbe) {
					fs.sort((a, b) => a.u - b.u);
					perProbe.set(pr, fs.filter((f, i) => i === 0 || f.u - fs[i - 1].u >= 1.5));
				}
				const n = Math.max(...[...perProbe.values()].map(fs => fs.length));
				const parts = Array.from({length: n}, () => []);
				for (const fs of perProbe.values()) {
					if (fs.length === n) fs.forEach((f, i) => parts[i].push(f));
					else {
						// fewer here: each goes with the part whose other crossings are nearest
						const centre = parts.map(pt => pt.length ? pt.reduce((a, f) => a + f.u, 0) / pt.length : null);
						for (const f of fs) {
							let best = 0;
							centre.forEach((c, i) => { if (c !== null && (centre[best] === null || Math.abs(c - f.u) < Math.abs(centre[best] - f.u))) best = i; });
							parts[best].push(f);
						}
					}
				}
				for (const pt of parts) if (pt.length) groups.push(pt);
			}
			const merged0 = groups.map(list => {
				const us = list.map(f => f.u).sort((a, b) => a - b);
				const ys = list.map(f => f.y).sort((a, b) => a - b);
				return {u: us[Math.floor(us.length / 2)], y: ys[Math.floor(ys.length / 2)], pieces: new Set(list.map(f => f.piece)), chains: new Set([list[0].chain]), split: groups.filter(g => g[0].chain === list[0].chain).length > 1,
					platform: list.some(f => f.platform), siding: list.every(f => f.siding),
					free: list.every(f => f.free), unused: list.every(f => f.unused), lines: [...new Set(list.flatMap(f => f.lines))]};
			}).sort((a, b) => a.u - b.u);
			const tracks = [];
			for (const f of merged0) {
				const last = tracks[tracks.length - 1];
				if (last && Math.abs(last.u - f.u) < 1.5) {
					last.platform = last.platform || f.platform; last.siding = last.siding && f.siding; last.free = last.free && f.free; last.unused = last.unused && f.unused;
					last.lines = [...new Set([...last.lines, ...f.lines])];
					for (const c of f.chains) last.chains.add(c);
					for (const q of f.pieces) last.pieces.add(q);
					last.split = last.split || f.split;
					continue;
				}
				tracks.push({...f, dirs: new Set(), names: new Set(), stopLines: new Set(), ext: [], sides: new Set(), known: false});
			}
			const trackOfChain = new Map();
			tracks.forEach((t, i) => { if (!t.split) for (const c of t.chains) trackOfChain.set(c, i); });
			if (!tracks.length) continue;
			const nearestTrack = u => { let t = null; for (const c of tracks) if (!t || Math.abs(c.u - u) < Math.abs(t.u - u)) t = c; return t && Math.abs(t.u - u) <= 2.5 ? t : null; };
			// which way trains run on each track, from the stops; where the platforms are; where trains go next
			const ends = {top: new Map(), bottom: new Map()};
			const trackOfVisit = v => {
				const r = platRail.get(v);
				if (r && trackOfChain.has(chainOf.get(r))) return tracks[trackOfChain.get(chainOf.get(r))];
				return nearestTrack(across(v.x, v.z));
			};
			for (const v of vis) {
				const t = trackOfVisit(v);
				if (!t) continue;
				t.platform = true;
				if (v.name) t.names.add(v.name);
				t.stopLines.add(v.line);
				t.ext.push(extentOf(v));
				// platform blocks on the right (+1) and/or left (-1) of this track in the drawing
				const sd = sideOf(v.x, v.y, v.z);
				if (sd) {
					const dot = sd[0] * rx + sd[1] * rz;
					if (Math.abs(dot) > 0.3) {
						if (sd[2] >= 2) { t.sides.add(Math.sign(dot)); t.known = true; }
						if (sd[3] >= 2) { t.sides.add(-Math.sign(dot)); t.known = true; }
					}
				}
				// prefer the platform rail's actual one-way travel direction over straight-line next-station vector
				// (which flips backward on curved / horseshoe approaches)
				const pr = platRail.get(v);
				let railDir = 0;
				if (pr && ((pr.flags & 12) === 4 || (pr.flags & 12) === 8)) {
					const pa = pr.pts[0], pb = pr.pts[pr.pts.length - 1];
					const sg = Math.sign(along(pb[0], pb[1]) - along(pa[0], pa[1]));
					if (sg) railDir = (pr.flags & 4) ? sg : -sg;
				}
				// which way trains leave; at a one-way arrival track still show its arrival direction
				if (!v.next || (v.prev && v.next.id === v.prev.id)) {
					if (railDir && !v.next) t.dirs.add(railDir);
					else t.reverses = true;
				} else {
					const o = v.next;
					const sgn = railDir || Math.sign(along(o.x, o.z) - along(v.x, v.z));
					if (sgn) t.dirs.add(sgn);
				}
				const nx = v.next && v.next.id !== st.id ? v.next : null;
				if (nx) {
					const dSide = railDir || Math.sign(along(nx.x, nx.z) - along(v.x, v.z));
					const side = dSide < 0 ? "top" : "bottom";
					if (!ends[side].has(nx.id)) ends[side].set(nx.id, {o: nx, plats: new Set(), lines: new Set()});
					const e = ends[side].get(nx.id);
					if (v.name) e.plats.add(v.name);
					e.lines.add(v.line);
				}
			}
			// drop unrelated distant yard / depot sidings and off-level non-platform tracks outside the station's platform corridor
			{
				const platUs = tracks.filter(t => t.stopLines.size > 0 || t.platform).map(t => t.u);
				if (platUs.length) {
					const minU = Math.min(...platUs), maxU = Math.max(...platUs);
					const keptTracks = tracks.filter(t => {
						if (t.stopLines.size > 0) return true;
						if (Math.abs((t.y ?? L.y) - L.y) > 1.5) return false;
						const margin = (t.unused || t.siding) ? 8 : 14;
						return t.u >= minU - margin && t.u <= maxU + margin;
					});
					if (keptTracks.length && keptTracks.length < tracks.length) {
						tracks.splice(0, tracks.length, ...keptTracks);
						trackOfChain.clear();
						tracks.forEach((t, i) => { if (!t.split) for (const c of t.chains) trackOfChain.set(c, i); });
					}
				}
			}
			// stations a track runs to that no stop here names (lines running through without a next stop listed)
			for (const v of vis) {
				const pv = v.prev && v.prev.id !== st.id ? v.prev : null;
				if (!pv) continue;
				const side = along(pv.x, pv.z) < along(v.x, v.z) ? "top" : "bottom";
				if (!ends.top.has(pv.id) && !ends.bottom.has(pv.id) && !v.next) ends[side].set(pv.id, {o: pv, plats: new Set(), lines: new Set([v.line]), from: true});
			}
			// tracks with no stop here: which way trains run on them, from the track itself (both ways shows both arrows)
			for (const t of tracks) {
				if (t.dirs.size || t.reverses || !t.pieces) continue;
				for (const q of t.pieces) {
					const a = q.pts[0], b = q.pts[q.pts.length - 1];
					const sg = Math.sign(along(b[0], b[1]) - along(a[0], a[1]));
					if (!sg) continue;
					if (q.flags & 4) t.dirs.add(sg);
					if (q.flags & 8) t.dirs.add(-sg);
				}
			}
			// dead ends: a track that stops (buffers) near the station instead of running on
			const rangeOf = t => t.ext.length ? [Math.min(...t.ext.map(e => e[0])), Math.max(...t.ext.map(e => e[1]))] : null;
			const pointOnPiece = (o, [px, pz]) => {
				for (let i = 0; i + 1 < o.pts.length; i++) {
					const [ax, az] = o.pts[i], [bx, bz] = o.pts[i + 1];
					const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
					const k = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
					const ex = ax + k * dx - px, ez = az + k * dz - pz;
					if (ex * ex + ez * ez < 0.36) return true;
				}
				return false;
			};
			for (const t of tracks) {
				if (!t.pieces) continue;
				const tr = rangeOf(t);
				for (const q of cand) {
					if (!t.chains.has(chainOf.get(q))) continue;
					// ignore dual-siding overlay pieces on a passenger platform track
					if (t.platform && (q.flags & 2) && !(q.flags & 1) && (!q.lines || !q.lines.length)) continue;
					for (const p of [q.pts[0], q.pts[q.pts.length - 1]]) {
						// nothing else ends or passes through there, on any level (a ramp or continuing through-track isn't a dead end)
						const key = endKeyOf(p);
						if (near(p[0], p[1], 2).some(o => o !== q && (o.pts.some(pp => endKeyOf(pp) === key) || pointOnPiece(o, p)))) continue;
						if (Math.abs(across(p[0], p[1]) - t.u) > 3) continue;
						const sp = along(p[0], p[1]);
						// ignore dual-siding / overlapping rail ends inside a platform's own span
						if (tr && sp > tr[0] + 2 && sp < tr[1] - 2) continue;
						if (t.stubAt === undefined || Math.abs(sp) < Math.abs(t.stubAt)) {
							t.stubAt = sp;
							// the track runs on from the dead end away from it (towards the middle of its pieces)
							const o = p === q.pts[0] ? q.pts[q.pts.length - 1] : q.pts[0];
							t.stubDir = Math.sign(along(o[0], o[1]) - sp) || 1;
						}
					}
				}
			}
			// platforms: an island between two neighbouring platform tracks with room between them (a middle track can
			// have one on each side), otherwise one at the side with more room
			const plats = [];
			const inIsland = new Set();
			for (let i = 0; i + 1 < tracks.length; i++) {
				const a = tracks[i], b = tracks[i + 1];
				if (!a.platform || !b.platform) continue;
				if (a.known || b.known) {
					// the world says where the platforms are: an island only if they face each other
					if (!(a.known ? a.sides.has(1) : true) || !(b.known ? b.sides.has(-1) : true) || b.u - a.u < 3) continue;
				} else if (b.u - a.u < 5.5) continue;
				const ra = rangeOf(a), rb = rangeOf(b);
				if (ra && rb && (ra[1] < rb[0] - 5 || rb[1] < ra[0] - 5)) continue; // staggered: two side platforms, not an island
				const r = ra && rb ? [Math.min(ra[0], rb[0]), Math.max(ra[1], rb[1])] : ra || rb || [-30, 30];
				plats.push({between: [i, i + 1], r});
				inIsland.add(i); inIsland.add(i + 1);
			}
			tracks.forEach((t, i) => {
				if (!t.platform) return;
				if (t.known) {
					// side platforms the world has that no island above covers
					for (const d of t.sides) {
						const covered = plats.some(p => p.between && (d > 0 ? p.between[0] === i : p.between[1] === i));
						if (!covered) plats.push({side: i, dir: d, r: rangeOf(t) || [-30, 30]});
					}
					if (t.sides.size) return;
				}
				if (inIsland.has(i)) return;
				const left = i > 0 ? t.u - tracks[i - 1].u : 99, right = i + 1 < tracks.length ? tracks[i + 1].u - t.u : 99;
				plats.push({side: i, dir: right >= left ? 1 : -1, r: rangeOf(t) || [-30, 30]});
			});
			// switches: track that leaves one drawn track for another (crossovers) or for a track not drawn here (junctions)
			const switches = [];
			const ti = u => { const t = nearestTrack(u); return t && Math.abs(t.u - u) <= 1.2 ? tracks.indexOf(t) : -1; };
			// which drawn track a point is on: its own piece's track, a point of a drawn track's piece, or by position
			const vKey = ([x, z]) => Math.round(x * 2) + "," + Math.round(z * 2);
			const vertexTrack = new Map();
			for (const t of cand) {
				const own = trackOfChain.get(chainOf.get(t));
				if (own === undefined) continue;
				for (const p of t.pts) {
					const k = vKey(p);
					if (!vertexTrack.has(k)) vertexTrack.set(k, new Set());
					vertexTrack.get(k).add(own);
				}
			}
			const trackAt = (t, i, u) => {
				const p = t.pts[i], here = vertexTrack.get(vKey(p));
				const own = trackOfChain.get(chainOf.get(t));
				const isEnd = i === 0 || i === t.pts.length - 1;
				// a track's end where it branches off another drawn track counts as on that one, so the switch shows
				if (isEnd && here) for (const o of here) if (o !== own) return o;
				if (isEnd && own !== undefined) { const o = ti(u); if (o >= 0 && o !== own) return o; }
				if (own !== undefined) return own;
				if (here && here.size) return [...here][0];
				return ti(u);
			};
			// real switches are where three or more pieces of track meet; a track that just curves away from where it's
			// drawn (tracks spreading out or closing up past the platforms) is not one
			const endKey = ([x, z]) => Math.round(x * 2) + "," + Math.round(z * 2);
			// (a vertex that three or more track ends meet at, counting a vertex in the middle of a piece as two ends; or a
			// piece's end that lands part-way along another piece, whose points are thinned out)
			const degree = new Map();
			for (const t of cand) t.pts.forEach((p, i) => degree.set(endKey(p), (degree.get(endKey(p)) || 0) + (i === 0 || i === t.pts.length - 1 ? 1 : 2)));
			const onOther = (t, [px, pz]) => cand.some(o => {
				if (o === t) return false;
				for (let i = 0; i + 1 < o.pts.length; i++) {
					const [ax, az] = o.pts[i], [bx, bz] = o.pts[i + 1];
					const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
					if (!l2) continue;
					const k = ((px - ax) * dx + (pz - az) * dz) / l2;
					if (k <= 0.001 || k >= 0.999) continue;
					const ex = ax + k * dx - px, ez = az + k * dz - pz;
					if (ex * ex + ez * ez < 0.5) return true;
				}
				return false;
			});
			const junctionCache = new Map();
			const junctionsOf = t => {
				if (!junctionCache.has(t)) {
					const last = t.pts.length - 1;
					junctionCache.set(t, t.pts.filter((p, i) => degree.get(endKey(p)) >= 3 || ((i === 0 || i === last) && onOther(t, p))).map(p => ({s: along(p[0], p[1]), u: across(p[0], p[1])})));
				}
				return junctionCache.get(t);
			};
			const junctionNear = (t, a, sw, b) => {
				let best = null;
				for (const j of junctionsOf(t)) {
					const ds = Math.abs(j.s - sw);
					if (ds < 40 && (Math.abs(j.u - tracks[a].u) <= 1.5 || (b !== undefined && Math.abs(j.u - tracks[b].u) <= 1.5))) {
						if (!best || ds < best.ds) best = {ds, j};
					}
				}
				return best ? best.j : null;
			};
			for (const t of cand) {
				let lastI = -1, lastS = 0, offS = null;
				for (let i = 0; i < t.pts.length; i++) {
					if (Math.abs(trackY(t, Math.min(i, t.pts.length - 2)) - L.y) > 3) { lastI = -1; continue; }
					const [x, z] = t.pts[i], s = along(x, z), u = across(x, z);
					if (Math.abs(s) > 200 || Math.abs(u) > 60) { lastI = -1; continue; }
					const k = trackAt(t, i, u);
					if (k >= 0) {
						if (lastI >= 0 && k !== lastI && Math.abs(s - lastS) < 120) {
							const j0 = junctionNear(t, lastI, lastS, k);
							const j1 = junctionNear(t, k, s, lastI);
							if (j0 || j1) {
								const s0 = j0 && Math.abs(j0.u - tracks[lastI].u) <= 1.5 ? j0.s : lastS;
								const s1 = j1 && Math.abs(j1.u - tracks[k].u) <= 1.5 ? j1.s : s;
								switches.push({a: lastI, b: k, s0, s1});
							}
						}
						else if (lastI < 0 && offS && Math.abs(s - offS.s) < 80) {
							const j = junctionNear(t, k, s);
							if (j) switches.push({a: k, out: offS.u > tracks[k].u ? 1 : -1, s0: j.s, s1: offS.s, u1: offS.u});
						}
						lastI = k; lastS = s; offS = null;
					} else if (lastI >= 0 && Math.abs(u - tracks[lastI].u) > 6) {
						const j = junctionNear(t, lastI, lastS);
						if (j) switches.push({a: lastI, out: u > tracks[lastI].u ? 1 : -1, s0: j.s, s1: s, u1: u});
						lastI = -1; offS = null;
					} else if (lastI < 0 && !offS) offS = {s, u};
				}
			}
			// how much of the station to draw: the platforms plus room for the switches near them
			let lo = Infinity, hi = -Infinity;
			for (const p of plats) { lo = Math.min(lo, p.r[0]); hi = Math.max(hi, p.r[1]); }
			if (!isFinite(lo)) { lo = -30; hi = 30; }
			const reach = 70;
			const sameSwitch = (k, w) => {
				if ((k.b !== undefined) !== (w.b !== undefined)) return false;
				if (k.b === undefined) {
					return k.a === w.a && k.out === w.out && Math.abs(Math.min(k.s0, k.s1) - Math.min(w.s0, w.s1)) < 6;
				}
				const ka = Math.min(k.a, k.b), kb = Math.max(k.a, k.b);
				const wa = Math.min(w.a, w.b), wb = Math.max(w.a, w.b);
				if (ka !== wa || kb !== wb) return false;
				const ksA = k.a < k.b ? k.s0 : k.s1, ksB = k.a < k.b ? k.s1 : k.s0;
				const wsA = w.a < w.b ? w.s0 : w.s1, wsB = w.a < w.b ? w.s1 : w.s0;
				return (Math.abs(ksA - wsA) < 6 && Math.abs(ksB - wsB) < 6)
					|| (Math.sign(ksB - ksA) === Math.sign(wsB - wsA) && Math.abs(Math.min(ksA, ksB) - Math.min(wsA, wsB)) < 6);
			};
			const keep = [];
			for (const w of switches) {
				if (!(Math.max(w.s0, w.s1) > lo - reach && Math.min(w.s0, w.s1) < hi + reach)) continue;
				// one mark per switch (same diagonal in either direction, or two tracks over the same points),
				// while keeping both opposite diagonals of a scissors / X-crossover
				if (keep.some(k => sameSwitch(k, w))) continue;
				keep.push(w);
			}
			for (const w of keep) { lo = Math.min(lo, w.s0, w.s1); hi = Math.max(hi, w.s0, w.s1); }
			if (keep.length) anySwitch = true;
			lo -= 12; hi += 12;
			const span = Math.max(hi - lo, 40);
			// drawn on Wikipedia's routemap grid (BSicons): 20-pixel tiles, a row per stretch along the station, a column per
			// track and per platform; switches as curves from one track's tile to the next
			const nRows = Math.max(7, Math.min(16, Math.round(span / 10)));
			const top = 18, PADX = 6;
			const rowOf = s => Math.max(0, Math.min(nRows - 1, Math.floor((s - lo) / span * nRows)));
			const Y = s => top + rowOf(s) * BS + BS / 2;
			const rowTop = s => top + rowOf(s) * BS;
			const H = top + nRows * BS + 4;
			const sideLeft = new Set(plats.filter(p => p.side !== undefined && p.dir < 0).map(p => p.side));
			const sideRight = new Set(plats.filter(p => p.side !== undefined && p.dir > 0).map(p => p.side));
			const island = new Set(plats.filter(p => p.between).map(p => p.between[0]));
			// staggered non-overlapping side platforms facing each other between adjacent tracks share one middle column
			const sharedMid = new Set();
			for (let i = 0; i + 1 < tracks.length; i++) {
				if (!island.has(i) && sideRight.has(i) && sideLeft.has(i + 1)) {
					const pr = plats.filter(p => p.side === i && p.dir > 0);
					const pl = plats.filter(p => p.side === i + 1 && p.dir < 0);
					const overlaps = pr.some(a => pl.some(b => !(rowTop(a.r[1]) + BS <= rowTop(b.r[0]) || rowTop(b.r[1]) + BS <= rowTop(a.r[0]))));
					if (!overlaps) sharedMid.add(i);
				}
			}
			const xs = [], platCol = new Map(); // track index -> x; "i:side" -> platform column x
			// track columns are a full tile wide; platform columns narrower, so the drawing fits the infobox
			const PW = 12;
			let x = PADX;
			const take = w => { const c = x + w / 2; x += w; return c; };
			tracks.forEach((t, i) => {
				if (sideLeft.has(i) && !sharedMid.has(i - 1)) platCol.set(`${i}:-1`, take(PW));
				xs.push(take(BS));
				if (island.has(i)) platCol.set(`${i}:island`, take(PW));
				else if (sharedMid.has(i)) {
					const col = take(PW);
					platCol.set(`${i}:1`, col);
					platCol.set(`${i + 1}:-1`, col);
				} else if (sideRight.has(i)) platCol.set(`${i}:1`, take(PW));
			});
			const W = x + PADX;
			let g = "";
			const platBoxes = [];
			for (const p of plats) {
				let y0 = rowTop(p.r[0]), y1 = rowTop(p.r[1]) + BS;
				const cx = p.between ? platCol.get(`${p.between[0]}:island`) : platCol.get(`${p.side}:${p.dir}`);
				if (cx === undefined) continue;
				// ensure staggered/short platform markers render at least 2 rows tall if space allows in this column
				if (y1 - y0 < BS * 2) {
					const otherInCol = plats.filter(o => o !== p && (o.between ? platCol.get(`${o.between[0]}:island`) : platCol.get(`${o.side}:${o.dir}`)) === cx);
					const tryExpand = (ny0, ny1) => ny0 >= top && ny1 <= top + nRows * BS && !otherInCol.some(o => !(ny1 <= rowTop(o.r[0]) || ny0 >= rowTop(o.r[1]) + BS));
					if (tryExpand(y0, y1 + BS)) y1 += BS;
					else if (tryExpand(y0 - BS, y1)) y0 -= BS;
				}
				platBoxes.push({cx, y0, y1});
				g += `<rect x="${cx - PW / 2 + 1}" y="${y0 + 1}" width="${PW - 2}" height="${y1 - y0 - 2}" fill="${PLAT}"/>`;
			}
			// switches, under the tracks: a crossover curves from one track's tile to the other's; a junction's other track
			// (not drawn here) curves off between the tracks, or beside the outermost one, and runs to the edge; two tracks
			// joining into one meet between them and carry on as one; a passing loop curves out and back
			const yEnd = (ya, yb, dir) => {
				const d = dir || (yb >= ya ? 1 : -1);
				const y = Math.abs(yb - ya) < BS ? ya + (d >= 0 ? BS : -BS) : yb;
				return Math.max(2, Math.min(H - 2, y));
			};
			const curve = (xa, ya, xb, yb, dir) => {
				yb = yEnd(ya, yb, dir);
				const ym = (ya + yb) / 2;
				return `<path class="tl-switch" d="M${xa} ${ya} C${xa} ${ym} ${xb} ${ym} ${xb} ${yb}" fill="none" stroke-width="3.2" stroke-linecap="round"/>`;
			};
			const vline = (x, ya, yb) => `<line class="tl-switch" x1="${x}" y1="${ya}" x2="${x}" y2="${yb}" stroke-width="3.2"/>`;
			const edgeY = w => (w.s1 > w.s0 ? H : 0);
			const besideX = (a, out) => { const nb = xs[a + out]; return nb !== undefined ? (xs[a] + nb) / 2 : xs[a] + out * BS / 2; };
			const cutsPlatformV = (lx, ya, yb) => {
				const mn = Math.min(ya, yb), mx = Math.max(ya, yb);
				return platBoxes.some(pb => Math.abs(lx - pb.cx) < PW / 2 + 1 && mx > pb.y0 + 2 && mn < pb.y1 - 2);
			};
			const cutsPlatformCross = (xa, ya, xb, yb) => {
				const mnX = Math.min(xa, xb), mxX = Math.max(xa, xb), mnY = Math.min(ya, yb), mxY = Math.max(ya, yb);
				return platBoxes.some(pb => pb.cx > mnX + 4 && pb.cx < mxX - 4 && mxY > pb.y0 + 4 && mnY < pb.y1 - 4);
			};
			const outs = keep.filter(w => w.b === undefined), merged = new Set();
			for (const p of outs) for (const q of outs) {
				if (merged.has(p) || merged.has(q) || q.a !== p.a + 1 || p.out !== 1 || q.out !== -1) continue;
				if (Math.sign(p.s1 - p.s0) !== Math.sign(q.s1 - q.s0) || Math.abs(p.s1 - q.s1) > 25) continue;
				const xm = (xs[p.a] + xs[q.a]) / 2, ym = yEnd(Y(p.s0), Y((p.s1 + q.s1) / 2), Math.sign(p.s1 - p.s0));
				if (cutsPlatformV(xm, ym, edgeY(p))) continue;
				merged.add(p); merged.add(q);
				g += curve(xs[p.a], Y(p.s0), xm, ym, Math.sign(p.s1 - p.s0)) + curve(xs[q.a], Y(q.s0), xm, ym, Math.sign(q.s1 - q.s0)) + vline(xm, ym, edgeY(p));
			}
			for (const p of outs) for (const q of outs) {
				if (p === q || merged.has(p) || merged.has(q) || p.a !== q.a || p.out !== q.out) continue;
				if (!(p.s1 > p.s0 && q.s1 < q.s0 && p.s0 < q.s0 && p.s1 <= q.s1 + 5)) continue;
				const x1 = besideX(p.a, p.out);
				const ya = yEnd(Y(p.s0), Y(p.s1), 1), yb = yEnd(Y(q.s0), Y(q.s1), -1);
				if (cutsPlatformV(x1, ya, yb)) continue;
				merged.add(p); merged.add(q);
				g += curve(xs[p.a], Y(p.s0), x1, ya, 1) + vline(x1, ya, yb) + curve(xs[q.a], Y(q.s0), x1, yb, -1);
			}
			for (const w of keep) {
				if (merged.has(w)) continue;
				const dir = Math.sign(w.s1 - w.s0);
				const y0 = Y(w.s0), y1 = yEnd(y0, Y(w.s1), dir);
				if (w.b !== undefined) {
					if (cutsPlatformCross(xs[w.a], y0, xs[w.b], y1)) continue;
					g += curve(xs[w.a], y0, xs[w.b], y1, dir);
					continue;
				}
				const x1 = besideX(w.a, w.out);
				if (cutsPlatformV(x1, y1, edgeY(w))) continue;
				g += curve(xs[w.a], y0, x1, y1, dir) + vline(x1, y1, edgeY(w));
			}
			tracks.forEach((t, i) => {
				const tx = xs[i];
				// a dead end inside the drawing: the track starts at a buffer stop there
				const stub = t.stubAt !== undefined && t.stubAt > lo && t.stubAt < hi;
				const yStub = stub ? (t.stubDir > 0 ? rowTop(t.stubAt) + 4 : rowTop(t.stubAt) + BS - 4) : 0;
				const yTop = stub && t.stubDir > 0 ? yStub : 0, yBot = stub && t.stubDir < 0 ? yStub : H;
				const pale = t.unused && !t.platform && !t.dirs.size;
				const dash = t.siding && !t.free ? ` stroke-dasharray="6 3"` : "";
				if (t.siding && !t.free) anySiding = true;
				if (pale) g += `<line class="tl-pale" x1="${tx}" y1="${yTop}" x2="${tx}" y2="${yBot}" stroke-width="4"${dash}/>`;
				else {
					const cs = colorsOf(t), n = cs.length, sw = n > 1 ? 3 : 4;
					cs.forEach((c, k) => {
						const ox = tx + (k - (n - 1) / 2) * sw;
						const Lm = lumOf(c);
						if (Lm > 0.55) g += `<line x1="${ox}" y1="${yTop}" x2="${ox}" y2="${yBot}" stroke="#3a3d40" stroke-width="${sw + 1.4}"${dash}/>`;
						else if (Lm < 0.06) g += `<line class="tl-darkcase" x1="${ox}" y1="${yTop}" x2="${ox}" y2="${yBot}" stroke-width="${sw + 1.4}"${dash}/>`;
						g += `<line x1="${ox}" y1="${yTop}" x2="${ox}" y2="${yBot}" stroke="${c}" stroke-width="${sw}"${dash}/>`;
					});
					t.arrow = cs[0];
				}
				if (stub) g += `<line class="tl-buffer" x1="${tx - 7}" y1="${yStub}" x2="${tx + 7}" y2="${yStub}" stroke-width="3.5" stroke-linecap="round"/>`;
				if (t.free) anyFree = true;
				if (pale) anyPale = true;
				const dirs = [...t.dirs];
				const r = rangeOf(t);
				const mid = r ? (rowTop(r[0]) + rowTop(r[1]) + BS) / 2 : H / 2;
				dirs.forEach((d, k) => {
					const cy = dirs.length > 1 ? (k === 0 ? mid - BS / 2 : mid + BS / 2) : mid;
					const tip = cy + d * 6, back = cy - d * 4;
					const ac = t.arrow || LINE;
					g += `<polygon points="${tx},${tip} ${tx - 4.5},${back} ${tx + 4.5},${back}" fill="#fff" stroke="${lumOf(ac) > 0.55 ? "#3a3d40" : ac}" stroke-width="1.5"/>`;
				});
				const nm = [...t.names].sort(platSort).join("/");
				if (nm) g += `<text class="tl-txt" x="${tx}" y="${(r ? rowTop(r[0]) : top) - 4}" text-anchor="middle" font-size="10" font-weight="700" stroke-width="3" paint-order="stroke">${esc(nm)}</text>`;
			});
			// where trains go: each destination with the platforms trains for it leave from
			const label = side => [...ends[side].values()].map(e => {
				const ps = [...e.plats].sort(platSort).map(p => `<span class="plat">${esc(p)}</span>`).join("");
				const chips = [...e.lines].map(l => lineChip(l)).join("");
				return `<div class="tl-dest">${ps}${chips ? `<span class="tl-chips">${chips}</span>` : ""}<span>${e.from ? "from" : "to"} ${link(e.o)}</span></div>`;
			}).join("");
			const names = [...new Set(vis.map(v => v.name).filter(Boolean))].sort(platSort);
			const levelYs = [...new Set(levels.map(q => q.y))];
			const lvl = levels.length > 1 ? `${levelYs.length > 1 ? `${L.y === levelYs[0] ? "Upper" : L.y === levelYs[levelYs.length - 1] ? "Lower" : "Middle"} level` : "Level"} (Y ${L.y})${names.length ? ` · platforms ${names.join(", ")}` : ""}` : "";
			out.push({axis: blockAxis, lvl, svg: `<svg class="tl-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Track layout">${g}</svg>`, top: label("top"), bottom: label("bottom")});
		}
		if (!out.length) return "";
		// compass: where north is in the drawing
		const compassFor = axis => {
			if (!axis) return "";
			const {ax, az} = axis;
			// right = (az, -ax) and down = (ax, az) in the world; north (0, -1) is (ax, -az) in the drawing
			const angle = Math.atan2(ax, az) * 180 / Math.PI;
			return `<span class="tl-north" title="North"><svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true"><g transform="rotate(${angle.toFixed(0)})"><polygon points="0,-7 4.5,5 0,2.5 -4.5,5" fill="currentColor"/></g></svg>N</span>`;
		};
		// the compass on the first drawing, and again on any drawing that faces another way
		const sameAxis = (a, b) => a && b && Math.abs(a.ax * b.ax + a.az * b.az) > 0.95 && a.ax * b.ax + a.az * b.az > 0;
		const key = [
			anySiding ? `<span><svg width="22" height="6" aria-hidden="true"><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" stroke-width="3" stroke-dasharray="6 3"/></svg> siding</span>` : "",
			anyPale ? `<span><svg width="22" height="6" aria-hidden="true"><line class="tl-pale" x1="0" y1="3" x2="22" y2="3" stroke-width="3"/></svg> not in service</span>` : "",
			anySwitch ? `<span><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style="vertical-align:-3px"><path class="tl-switch" d="M4 13 C4 8 12 8 12 3" fill="none" stroke-width="2.4" stroke-linecap="round"/><line x1="4" y1="0" x2="4" y2="16" stroke="currentColor" stroke-width="2.4"/><line x1="12" y1="0" x2="12" y2="16" stroke="currentColor" stroke-width="2.4"/></svg> switch</span>` : ""].filter(Boolean).join("");
		const blocksHtml = out.map((b, i) => `${b.lvl ? `<div class="tl-level">${b.lvl}</div>` : ""}<div class="tl-wrap"><div class="tl-diagrams">${b.svg}</div><div class="tl-labels"><div class="tl-top">${b.top}</div>${i === 0 || !sameAxis(b.axis, out[0].axis) ? compassFor(b.axis) : ""}<div class="tl-bottom">${b.bottom}</div></div></div>`).join("");
		return `<div class="tl-key">${key}</div>${blocksHtml}`;
	}

	function stationParts(page, meta = page.meta || {}) {
		const st = page.station;
		const lines = [...st.lines].map(k => net.lines.get(k));
		const others = otherNames(st.name);
		const links = lines.map(l => `[[${l.page.title}]]`);
		const list = links.length > 1 ? links.slice(0, -1).join(", ") + " and " + links[links.length - 1] : links[0];
		const airport = isAirport(st.name);
		let lead = `<b>${esc(mainTitle(st.name))}</b>${airport ? " " + PLANE : ""}${others.length ? ` (${others.map(esc).join(" / ")})` : ""} is ${airport ? "an airport" : "a"} station on the ${list} of the [[${config.networkPage}]]${String(st.dimName).includes("overworld") ? "" : ` in ${esc(st.dimName)}`}.`;
		if (lines.length > 1) lead += ` It is an interchange between ${lines.length} lines.`;
		// stations linked to it in the game as connections: a short walk to more lines
		const near = (st.connections || []).map(id => net.stations.get(`${st.dim}:${id}`)).filter(o => o && o.id !== st.id && o.page);
		if (near.length) {
			const nl = near.map(o => {
				const extra = [...o.lines].filter(k => !st.lines.has(k)).map(k => net.lines.get(k)).filter(l => l && l.page);
				return `[[${o.page.title}]]${extra.length ? ` (${extra.map(l => `[[${l.page.title}]]`).join(", ")})` : ""}`;
			});
			lead += ` It has a walking connection to ${nl.length > 1 ? nl.slice(0, -1).join(", ") + " and " + nl[nl.length - 1] : nl[0]}.`;
		}
		// the transit systems (agencies) and divisions its lines belong to, from each line's page
		const systems = new Map();
		for (const l of lines) {
			const ib = l.page && l.page.meta && l.page.meta.infobox;
			if (!ib || !ib.Operator) continue;
			const op = String(ib.Operator);
			if (!systems.has(op)) systems.set(op, new Set());
			if (ib.Division) systems.get(op).add(String(ib.Division));
		}
		const systemText = [...systems].map(([op, divs]) => divs.size ? `${op} (${[...divs].join(" and ")})` : op);
		if (systemText.length) lead += ` It is part of the ${systemText.length > 1 ? systemText.slice(0, -1).join(", ") + " and " + systemText[systemText.length - 1] : systemText[0]}.`;
		const link = stLinkFor(st.dim);
		const nameOfStop = e => { const info = net.stations.get(`${st.dim}:${e.id}`); return esc(mainTitle(info ? info.name : e.name)); };
		// which lines run between two stations (either way), to show by each neighbour like Wikipedia does
		const hop = new Map();
		for (const l of net.lines.values()) {
			if (l.dim !== st.dim) continue;
			for (const r of l.routes) for (let k = 1; k < r.stations.length; k++) {
				const x = r.stations[k - 1].id, y = r.stations[k].id;
				if (x !== st.id && y !== st.id) continue;
				const key = x === st.id ? y : x;
				if (!hop.has(key)) hop.set(key, new Set());
				hop.get(key).add(l.key);
			}
		}
		const hopChips = s => [...(hop.get(s.id) || [])].map(k => net.lines.get(k)).filter(l => st.lines.has(l.key)).map(l => lineChip(l)).join(" ");
		// express or local here (from the express sections and express lines)
		const patternOf = line => {
			for (const sec of expressSections) {
				if (!sec || (sec.line !== line.page.title && sec.local !== line.page.title)) continue;
				// only inside the stretch the section covers
				const ep = find(sec.line);
				if (!ep || ep.kind !== "line") continue;
				const order = oneWay([...ep.line.routes].sort((a, b) => b.stations.length - a.stations.length)[0].stations);
				const nm = s => { const x = net.stations.get(`${st.dim}:${s.id}`); return String(x ? x.name : s.name || "").split("|")[0].trim(); };
				const i1 = order.findIndex(s => nm(s) === sec.from), i2 = order.findIndex(s => nm(s) === sec.to), here = order.findIndex(s => s.id === st.id);
				if (i1 < 0 || i2 < 0 || here < Math.min(i1, i2) || here > Math.max(i1, i2)) continue;
				return sec.line === line.page.title ? "Express" : "Local";
			}
			if (line.expressSection && line.expressSection.has(st.id)) return "Express";
			if ([...net.lines.values()].some(e => e.localKey === line.key && e.expressSection && e.expressSection.has(st.id))) return "Local";
			return "";
		};
		const systemOf = l => { const ib = l.page && l.page.meta && l.page.meta.infobox; return ib && ib.Operator ? String(ib.Operator) : config.networkName; };
		const svcRows = new Map(); // system -> [row html]
		for (const line of lines) for (const r of line.routes) {
			const circular = r.circularState && r.circularState !== "NONE";
			const half = circular ? r.stations : oneWay(r.stations);
			const sts = half.some(s => s.id === st.id) ? half : r.stations;
			const i = sts.findIndex(s => s.id === st.id);
			if (i < 0) continue;
			const prev = i > 0 ? sts[i - 1] : circular ? sts[sts.length - 1] : null;
			const next = i < sts.length - 1 ? sts[i + 1] : circular ? sts[0] : null;
			const cell = (s, end) => s ? `<div class="nb-name"><span>${link(s)}</span>${hopChips(s) ? `<span class="nb-chips">${hopChips(s)}</span>` : ""}</div><div class="nb-to">toward ${link(end)}</div>` : `<i>Terminus</i>`;
			const pat = patternOf(line);
			const c = lineHex(line);
			const row = `<tr><td class="nb">${cell(prev, sts[0])}</td><td class="stripe" style="background:${c}"></td><td class="svc">${lineChip(line).replace("chip-img", "chip-img big").replace('class="chip"', 'class="chip big"')}<div class="svc-name">[[${line.page.title}|${mainTitle(line.name)}]]</div>${pat ? `<div class="svc-pat">${pat}</div>` : ""}</td><td class="stripe" style="background:${c}"></td><td class="nb">${cell(next, sts[sts.length - 1])}</td></tr>`;
			const sys = systemOf(line);
			if (!svcRows.has(sys)) svcRows.set(sys, []);
			if (!svcRows.get(sys).includes(row)) svcRows.get(sys).push(row);
		}
		const servicesBox = [...svcRows].map(([sys, rs]) => `<table class="ibs-svc"><tr><th class="nb-h">Preceding station</th><th colspan="3" class="sys-h">${esc(sys)}</th><th class="nb-h">Following station</th></tr>${rs.join("")}</table>`).join("");
		let after = "";
		// which platform each line stops at, and which way it is heading from there
		const plats = new Map(); // platform -> Map(line key -> Set(direction html))
		// both ways round: a route the other way (dropped as a duplicate line) can use other platforms
		for (const line of lines) for (const r of [...line.routes, ...line.reverseRoutes]) for (const v of routeVisits(r)) {
			if (v.id !== st.id || !v.platform) continue;
			// a loop that lists this station again at its end: that stop is the arrival, not another way round
			if (v.kind === "loop" && v.next && v.next.id === st.id) continue;
			const dir = v.kind === "dep" ? (v.toward ? `toward ${link(v.toward)}` : `toward ${link(v.next)} and the loop`)
				: v.kind === "loop" ? `round the loop, next ${link(v.next)}`
				: v.kind === "term" ? "<i>terminus (turns back here)</i>" : "<i>terminates here</i>";
			const add = (p, d) => {
				if (!plats.has(p)) plats.set(p, new Map());
				const byLine = plats.get(p);
				if (!byLine.has(line.key)) byLine.set(line.key, new Set());
				byLine.get(line.key).add(d);
			};
			add(v.platform, dir);
			// free track: platforms the route's trains may use instead of the one it lists
			const s = r.stations[v.i];
			for (const g of (net.freeTrackByRoute && net.freeTrackByRoute.get(String(r.id || "").toUpperCase())) || []) {
				if (Math.abs(g.at[0] - s.x) > 1 || Math.abs(g.at[1] - s.y) > 1 || Math.abs(g.at[2] - s.z) > 1) continue;
				for (const a of g.alts) if (String(a[3]).trim() && String(a[3]).trim() !== v.platform) add(String(a[3]).trim(), `${dir} <span class="free-note">(free track, when platform ${esc(v.platform)} is taken)</span>`);
			}
		}
		const platNames = [...plats.keys()].sort(platSort);
		if (platNames.length) {
			after += `<h2 id="Platforms"><span class="mw-headline">Platforms</span></h2><table class="wikitable platforms"><tr><th>Platform</th><th>Line</th><th>Direction</th></tr>`;
			for (const p of platNames) {
				const byLine = [...plats.get(p)].map(([k, dirs]) => {
					const l = net.lines.get(k);
					// an arrival only matters where the line doesn't also leave from here
					const ds = [...dirs];
					const real = ds.filter(d => !d.startsWith("<i>terminates"));
					return {l, dirs: real.length ? real : ds};
				});
				byLine.forEach(({l, dirs}, i) => {
					after += `<tr>${i === 0 ? `<td class="plat-name" rowspan="${byLine.length}"><span class="plat">${esc(p)}</span></td>` : ""}<td class="svc-line" style="border-left:6px solid ${lineHex(l)}">${lineChip(l)} [[${l.page.title}|${mainTitle(l.name)}]]</td><td>${dirs.join("<br>")}</td></tr>`;
				});
			}
			after += `</table>`;
		}
		const photo = photoOf(st);
		// platform levels: platforms within a couple of blocks' height of each other share a level
		const ys = [...st.platforms].map(k => +k.split(",")[1]).sort((x, y) => x - y);
		let levels = ys.length ? 1 : 0;
		for (let k = 1; k < ys.length; k++) if (ys[k] - ys[k - 1] > 2) levels++;
		const ibMeta = meta && meta.infobox && typeof meta.infobox === "object" ? meta.infobox : {};
		const LATER = /^(opened|closed|rebuilt|former names?|previous names?|accessible|code|station code|history|architect)$/i;
		const metaRows = later => Object.entries(ibMeta).filter(([k]) => !/^(image|caption|title|color|logo)$/i.test(k) && LATER.test(k) === later).map(([k, v]) => [esc(k), wikiLinks(esc(v))]);
		const servicesCell = lines.map(l => {
			const pat = patternOf(l);
			const ps = [...plats].filter(([, byLine]) => byLine.has(l.key)).map(([p]) => p).sort(platSort);
			const note = [pat ? pat.toLowerCase() : "", ps.length ? `platform${ps.length > 1 ? "s" : ""} ${ps.join(", ")}` : ""].filter(Boolean).join("; ");
			return `<div class="ibs-service">${lineChip(l)} <span>[[${l.page.title}|${mainTitle(l.name)}]]${note ? ` <small>(${esc(note)})</small>` : ""}</span></div>`;
		}).join("");
		const lifts = st.lift === true ? "♿ Yes (lifts)" : st.lift === false ? "No" : null;
		const bar = t => `<tr><th colspan="2" class="ibs-bar">${t}</th></tr>`;
		let layout = "";
		try { layout = trackLayoutHtml(st); } catch (e) { layout = ""; console.error("track layout", st.name, e); }
		const row = r => r && r[1] !== undefined && r[1] !== null && r[1] !== "" ? `<tr><th>${r[0]}</th><td>${r[1]}</td></tr>` : "";
		// stations linked in the game as connections, a short walk away: a full-width section so nothing wraps
		const walkBox = near.map(o => {
			const extra = [...o.lines].filter(k => !st.lines.has(k)).map(k => net.lines.get(k)).filter(Boolean);
			const m = Math.round(Math.hypot(o.x - st.x, o.z - st.z) / 10) * 10;
			return `<tr class="ibs-walk"><td colspan="2"><div class="ibs-walk-top"><span class="ibs-walk-name">[[${o.page.title}|${mainTitle(o.name)}]]</span><span class="ibs-walk-dist">${m} blocks</span></div>${extra.length ? `<div class="ibs-walk-lines">${extra.map(l => lineChip(l)).join(" ")}</div>` : ""}</td></tr>`;
		}).join("");
		const box = `<table class="infobox ib-station">` +
			`<tr><th colspan="2" class="ibs-head"><div class="ibs-name">${esc(mainTitle(st.name))}${airport ? " " + PLANE : ""}</div>${others.length ? `<div class="ibs-other">${others.map(esc).join(" · ")}</div>` : ""}<div class="ibs-bullets">${lines.map(l => lineChip(l)).join(" ")}</div></th></tr>` +
			(photo ? `<tr><td colspan="2" class="ibs-photo">${photo}</td></tr>` : "") +
			bar("Station statistics") +
			[
				airport ? ["Type", `${PLANE} Airport station`] : null,
				systems.size ? [systems.size > 1 ? "Systems" : "System", [...systems.keys()].map(esc).join("<br>")] : null,
				[...systems.values()].some(d => d.size) ? ["Division", [...new Set([...systems.values()].flatMap(d => [...d]))].map(esc).join("<br>")] : null,
				...metaRows(false),
				["Coordinates", `X ${st.x}, Y ${st.y}, Z ${st.z}`],
				["Teleport", `<span class="tp"><code class="tp-cmd">/tp @p ${st.x} ${st.y} ${st.z}</code><button type="button" class="tp-copy" title="Copy the command" aria-label="Copy the command"><svg class="ic-copy" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="5.5" y="1.5" width="9" height="10.5" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="1.5" y="4.5" width="9" height="10.5" rx="1.8" fill="#fff" stroke="currentColor" stroke-width="1.5"/></svg></button></span>`],
				["Services", servicesCell],
				levels > 1 ? ["Levels", String(levels)] : null,
				["Platforms", `${st.platforms.size}${platNames.length ? `<div class="ibs-plats">${platNames.map(p => `<span class="plat">${esc(p)}</span>`).join(" ")}</div>` : ""}`],
				countyOf(st.name) ? ["County", `${countyLink(countyOf(st.name))}, [[${counties.city || "Greenfield"}]]`] : null,
				(() => { const i = stationZoneIndex(st); return i >= 0 ? ["Fare zone", `<a href="${urlOf("Fares")}#${zoneAnchor(fareZones.zones[i].name)}">${esc(fareZones.zones[i].name)}</a>`] : null; })(),
				["Dimension", esc(st.dimName)],
			].map(row).join("") +
			(walkBox ? bar("Walking connections") + walkBox : "") +
			bar("Other information") +
			[
				...metaRows(true),
				lifts ? ["Accessible", lifts] : null,
				config.mapUrl ? ["Track map", `<a href="${config.mapUrl}#${st.dim}/${st.x}/${st.z}/2">Show the tracks here</a>`] : null,
			].map(row).join("") +
			(servicesBox ? bar("Services") + `<tr><td colspan="2" class="ibs-svc-cell">${servicesBox}</td></tr>` : "") +
			(layout ? `<tr><th colspan="2" class="ibs-bar tl-bar">Track layout<button type="button" class="tl-toggle" aria-expanded="true">[hide]</button></th></tr><tr class="tl-row"><td colspan="2"><div class="tl-legend"><a href="https://en.wikipedia.org/wiki/Template:Railway_track_legend" rel="noopener">Legend</a></div>${layout}</td></tr>` : "") +
			`</table>`;
		return {box, lead, after};
	}

	/** A loop drawn as a rectangle with rounded corners: the first station at the top, where the stem (if any)
	 * joins, then clockwise down the right side and back up the left, one station every 36 px so names never collide. */
	// ---- routemaps in the style of Wikipedia's {{Routemap}} (BSicons): one row per 20-pixel tile, a column per
	// track. A tile is "+"-joined parts: N S E W (half lines from the middle to that edge), aNE aNW aSE aSW (quarter
	// arcs from the top/bottom middle to the right/left middle), bhf (station), int (interchange station), hst (a
	// passed stop); a leading "x" on a part draws it pale (a line that doesn't run there)
	const BS = 20;
	function bsTile(code, color, col) {
		if (!code) return "";
		const x0 = col * BS, cx = x0 + BS / 2, cy = BS / 2;
		let lines = "", stops = "";
		for (let part of String(code).split("+")) {
			const pale = part.startsWith("x") && part.length > 1;
			if (pale) part = part.slice(1);
			const st = `stroke="${color}" stroke-width="4"${pale ? ' stroke-opacity="0.35"' : ""} fill="none"`;
			const seg = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${st}/>`;
			if (part === "N") lines += seg(cx, 0, cx, cy);
			else if (part === "S") lines += seg(cx, cy, cx, BS);
			else if (part === "E") lines += seg(cx, cy, x0 + BS, cy);
			else if (part === "W") lines += seg(x0, cy, cx, cy);
			else if (part === "aNE") lines += `<path d="M${cx} 0 Q${cx} ${cy} ${x0 + BS} ${cy}" ${st}/>`;
			else if (part === "aNW") lines += `<path d="M${cx} 0 Q${cx} ${cy} ${x0} ${cy}" ${st}/>`;
			else if (part === "aSE") lines += `<path d="M${cx} ${BS} Q${cx} ${cy} ${x0 + BS} ${cy}" ${st}/>`;
			else if (part === "aSW") lines += `<path d="M${cx} ${BS} Q${cx} ${cy} ${x0} ${cy}" ${st}/>`;
			else if (part === "bhf") stops += `<circle cx="${cx}" cy="${cy}" r="5.5" fill="${color}"${pale ? ' fill-opacity="0.35"' : ""}/>`;
			else if (part === "int") stops += `<circle class="rm-int" cx="${cx}" cy="${cy}" r="5.5" stroke-width="2.5"/>`;
			else if (part === "hst") stops += `<circle class="rm-hst" cx="${cx}" cy="${cy}" r="3.5" stroke="${color}" stroke-width="2.5"${pale ? ' stroke-opacity="0.5"' : ""}/>`;
		}
		return lines + stops;
	}
	// the same tiles drawn to fill a table cell of any height: lines run to the cell's edges, stops and curves sit in
	// its middle
	function bsCell(tiles, color) {
		let h = "";
		tiles.forEach((code, col) => {
			if (!code) return;
			const x0 = col * BS, cx = x0 + BS / 2;
			for (let part of String(code).split("+")) {
				const pale = part.startsWith("x") && part.length > 1;
				if (pale) part = part.slice(1);
				const op = pale ? "opacity:.35;" : "";
				const v = (top, bottom) => `<i class="rt-seg" style="${op}left:${cx - 2}px;width:4px;top:${top};bottom:${bottom};background:${color}"></i>`;
				const hz = (left, width) => `<i class="rt-seg" style="${op}left:${left}px;width:${width}px;top:calc(50% - 2px);height:4px;background:${color}"></i>`;
				const arc = d => `<svg class="rt-mid" style="left:${x0}px" width="${BS}" height="${BS}" viewBox="0 0 ${BS} ${BS}"><path d="${d}" stroke="${color}" stroke-width="4" fill="none"${pale ? ' stroke-opacity=".35"' : ""}/></svg>`;
				const mid = BS / 2;
				if (part === "N") h += v("-1px", "50%");
				else if (part === "S") h += v("50%", "-1px");
				else if (part === "E") h += hz(cx, BS / 2);
				else if (part === "W") h += hz(x0, BS / 2);
				else if (part === "aNE") h += v("-1px", `calc(50% + ${mid}px)`) + arc(`M${mid} 0 Q${mid} ${mid} ${BS} ${mid}`);
				else if (part === "aNW") h += v("-1px", `calc(50% + ${mid}px)`) + arc(`M${mid} 0 Q${mid} ${mid} 0 ${mid}`);
				else if (part === "aSE") h += v(`calc(50% + ${mid}px)`, "-1px") + arc(`M${mid} ${BS} Q${mid} ${mid} ${BS} ${mid}`);
				else if (part === "aSW") h += v(`calc(50% + ${mid}px)`, "-1px") + arc(`M${mid} ${BS} Q${mid} ${mid} 0 ${mid}`);
				else if (part === "adn") h += `<svg class="rt-arrow" style="left:${cx - 6}px;top:-6px" width="12" height="12" viewBox="0 0 10 10"><path d="M0.5 1.5 L9.5 1.5 L5 8.5 Z"/></svg>`;
				else if (part === "aup") h += `<svg class="rt-arrow" style="left:${cx - 6}px;top:calc(50% - 6px)" width="12" height="12" viewBox="0 0 10 10"><path d="M0.5 8.5 L9.5 8.5 L5 1.5 Z"/></svg>`;
				else if (part === "bhf") h += `<svg class="rt-mid" style="left:${x0}px" width="${BS}" height="${BS}" viewBox="0 0 ${BS} ${BS}"><circle cx="${mid}" cy="${mid}" r="5.5" fill="${color}"${pale ? ' fill-opacity=".35"' : ""}/></svg>`;
				else if (part === "int") h += `<svg class="rt-mid" style="left:${x0}px" width="${BS}" height="${BS}" viewBox="0 0 ${BS} ${BS}"><circle class="rm-int" cx="${mid}" cy="${mid}" r="5.5" stroke-width="2.5"/></svg>`;
				else if (part === "hst") h += `<svg class="rt-mid" style="left:${x0}px" width="${BS}" height="${BS}" viewBox="0 0 ${BS} ${BS}"><circle class="rm-hst" cx="${mid}" cy="${mid}" r="3.5" stroke="${color}" stroke-width="2.5"${pale ? ' stroke-opacity=".5"' : ""}/></svg>`;
			}
		});
		return `<div class="rt-cell" style="width:${tiles.length * BS}px">${h}</div>`;
	}
	// one row: tiles (one per column), text to the left (loops) and to the right
	const bsRow = (tiles, color, left, right, cls = "") => {
		const w = tiles.length * BS;
		return `<div class="rm-row${cls ? " " + cls : ""}"><div class="rm-l">${left || ""}</div><svg class="rm-icons" width="${w}" height="${BS}" viewBox="0 0 ${w} ${BS}" aria-hidden="true">${tiles.map((t, i) => bsTile(t, color, i)).join("")}</svg><div class="rm-r">${right || ""}</div></div>`;
	};

	// a loop line as a map: the loop as a rounded rectangle with its stations spaced evenly round it in route order
	// (clockwise or anticlockwise, as the real loop runs), names outside it, and a stem of stations off to the left
	function loopMap(L, stem, color, oneWay, transfersOf, link, nameOf) {
		const ci = parseInt(String(color).replace("#", ""), 16) || 0;
		const arrowInk = (0.299 * ((ci >> 16) & 255) + 0.587 * ((ci >> 8) & 255) + 0.114 * (ci & 255)) / 255 > 0.5 ? "#000" : "#fff";
		const N = L.length, r = 50, gap = 86;
		const P = Math.max(680, N * gap);
		const H = Math.max(150, Math.min(280, Math.round(P * 0.17)));
		const W = Math.max(H + 40, (P - 2 * (H - 2 * r) - 2 * Math.PI * r) / 2 + 2 * r);
		const L0 = 0, T0 = 0, R0 = W, B0 = H, cy = H / 2;
		// the perimeter, clockwise from the middle of the left side
		const segs = [];
		const line = (x1, y1, x2, y2) => segs.push({len: Math.hypot(x2 - x1, y2 - y1), at: t => [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t], ang: Math.atan2(y2 - y1, x2 - x1)});
		const arc = (cx, cyy, a0) => segs.push({len: Math.PI * r / 2, at: t => [cx + r * Math.cos(a0 + t * Math.PI / 2), cyy + r * Math.sin(a0 + t * Math.PI / 2)], angAt: t => a0 + t * Math.PI / 2 + Math.PI / 2});
		// with a stem the loop is open on the left: the stem forks into its two ends (a Y), so stations go round the rest
		const open = stem.length > 0;
		if (!open) line(L0, cy, L0, T0 + r);
		arc(L0 + r, T0 + r, Math.PI);
		line(L0 + r, T0, R0 - r, T0);
		arc(R0 - r, T0 + r, -Math.PI / 2);
		line(R0, T0 + r, R0, B0 - r);
		arc(R0 - r, B0 - r, 0);
		line(R0 - r, B0, L0 + r, B0);
		arc(L0 + r, B0 - r, Math.PI / 2);
		if (!open) line(L0, B0 - r, L0, cy);
		const per = segs.reduce((a, g) => a + g.len, 0);
		const pointAt = d => {
			d = open ? Math.max(0, Math.min(per, d)) : ((d % per) + per) % per;
			for (const g of segs) {
				if (d <= g.len) {
					const t = g.len ? d / g.len : 0;
					return {p: g.at(t), ang: g.angAt ? g.angAt(t) : g.ang};
				}
				d -= g.len;
			}
			return {p: segs[0].at(0), ang: segs[0].ang};
		};
		// which way round: the real loop's turning direction (screen y = world z)
		let area = 0;
		for (let i = 0; i < N; i++) {
			const a = L[i], b = L[(i + 1) % N];
			area += a.x * b.z - b.x * a.z;
		}
		const cw = area >= 0;
		const step = per / N;
		const posOf = i => open ? (cw ? i * step : (N - i) * step) : cw ? i * step : -i * step;
		const Jx = L0 - 34;
		let svg = open
			? `<path d="M${L0},${T0 + r} A${r},${r} 0 0 1 ${L0 + r},${T0} L${R0 - r},${T0} A${r},${r} 0 0 1 ${R0},${T0 + r} L${R0},${B0 - r} A${r},${r} 0 0 1 ${R0 - r},${B0} L${L0 + r},${B0} A${r},${r} 0 0 1 ${L0},${B0 - r}" fill="none" stroke="${color}" stroke-width="7"/>` +
				`<path d="M${Jx},${cy} C${Jx + 24},${cy} ${L0},${T0 + r + 18} ${L0},${T0 + r} M${Jx},${cy} C${Jx + 24},${cy} ${L0},${B0 - r - 18} ${L0},${B0 - r}" fill="none" stroke="${color}" stroke-width="7"/>`
			: `<rect x="${L0}" y="${T0}" width="${W}" height="${H}" rx="${r}" fill="none" stroke="${color}" stroke-width="7"/>`;
		const specs = []; // labels: {kind, x, y, w, html}
		const chipList = s => transfersOf(s);
		const labelHtml = (s, bold) => `<span class="lm-name${bold ? " lm-end" : ""}">${link(s)}</span>${chipList(s).length ? `<span class="lm-chips">${chipList(s).map(t => lineChip(t)).join("")}</span>` : ""}`;
		const widthOf = s => mainTitle(nameOf(s)).length * 7.4 + chipList(s).length * 18 + 8;
		const dot = (x, y, s) => transfersOf(s).length ? `<circle class="lm-int" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" stroke-width="3"/>` : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6.5" fill="${color}" stroke="var(--bg)" stroke-width="2"/>`;
		if (oneWay) {
			for (let i = 0; i < N; i++) {
				const {p: [x, y], ang} = pointAt(posOf(i + 0.5));
				const deg = ang * 180 / Math.PI + (cw ? 0 : 180);
				// a round badge in the line's colour with a bold arrow in it, so it shows up on any line colour
				svg += `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${deg.toFixed(1)})"><circle r="10" fill="${color}" stroke="var(--bg)" stroke-width="2"/><path d="M-4,-5.5 L5,0 L-4,5.5 Z" fill="${arrowInk}"/></g>`;
			}
		}
		L.forEach((s, i) => {
			if (i === 0 && stem.length) return; // where a stem joins, its station sits on the stem: the loop only forks there
			const {p: [x, y]} = pointAt(posOf(i));
			svg += dot(x, y, s);
			const side = i === 0 && stem.length ? "join" : y <= T0 + r * 0.6 ? "up" : y >= B0 - r * 0.6 ? "down" : x < (L0 + R0) / 2 ? "left" : "right";
			specs.push({kind: side, x, y, w: widthOf(s), html: labelHtml(s, i === 0)});
		});
		const SG = 38;
		let sx = L0, bottom = B0;
		if (stem.length) {
			// out from the first stop: a column of stations down the left with names beside them, the station where the
			// loop starts at the top, then a curve in to the loop, which forks there both ways round
			sx = L0 - 70;
			const col = [...stem, L[0]];
			const topY = cy + 34, firstGap = SG * 1.5;
			const ys = col.map((_, k) => k === col.length - 1 ? topY : topY + firstGap + (col.length - 2 - k) * SG);
			bottom = ys[0];
			svg += `<path d="M${sx},${ys[0]} L${sx},${cy + 24} Q${sx},${cy} ${sx + 24},${cy} L${Jx},${cy}" fill="none" stroke="${color}" stroke-width="7"/>`;
			col.forEach((s, k) => {
				svg += dot(sx, ys[k], s);
				specs.push({kind: "left", x: sx, y: ys[k], w: widthOf(s), html: labelHtml(s, k === 0 || k === col.length - 1)});
			});
		}
		// fit the drawing round everything: the loop, the stem and every name
		const cs = Math.cos(35 * Math.PI / 180), sn = Math.sin(35 * Math.PI / 180);
		let x1 = sx - 10, y1 = T0, x2 = R0, y2 = Math.max(B0, bottom + 14);
		for (const l of specs) {
			if (l.kind === "up") { x2 = Math.max(x2, l.x + l.w * cs); y1 = Math.min(y1, l.y - 16 - l.w * sn - 12); }
			else if (l.kind === "down") { x2 = Math.max(x2, l.x + l.w * cs); y2 = Math.max(y2, l.y + 16 + l.w * sn + 12); }
			else if (l.kind === "left") x1 = Math.min(x1, l.x - 14 - l.w);
			else if (l.kind === "join") x1 = Math.min(x1, l.x - 14 - l.w);
			else if (l.kind === "right") x2 = Math.max(x2, l.x + 14 + l.w);
			else if (l.kind === "below") { x1 = Math.min(x1, l.x - 68); y2 = Math.max(y2, l.y + 70); }
		}
		const pad = 12, dx = pad - x1, dy = pad - y1;
		const total = Math.ceil(x2 - x1 + 2 * pad), height = Math.ceil(y2 - y1 + 2 * pad);
		let labels = "";
		for (const l of specs) {
			const X = l.x + dx, Y = l.y + dy;
			if (l.kind === "up") labels += `<div class="lm-label lm-up" style="left:${(X - 4).toFixed(0)}px;top:${(Y - 16).toFixed(0)}px">${l.html}</div>`;
			else if (l.kind === "down") labels += `<div class="lm-label lm-down" style="left:${(X - 4).toFixed(0)}px;top:${(Y + 16).toFixed(0)}px">${l.html}</div>`;
			else if (l.kind === "left") labels += `<div class="lm-label lm-left" style="right:${(total - X + 14).toFixed(0)}px;top:${Y.toFixed(0)}px">${l.html}</div>`;
			else if (l.kind === "join") labels += `<div class="lm-label lm-left lm-join" style="right:${(total - X + 14).toFixed(0)}px;top:${(Y - 16).toFixed(0)}px">${l.html}</div>`;
			else if (l.kind === "right") labels += `<div class="lm-label lm-right" style="left:${(X + 14).toFixed(0)}px;top:${Y.toFixed(0)}px">${l.html}</div>`;
			else labels += `<div class="lm-label lm-below" style="left:${(X - 62).toFixed(0)}px;top:${(Y + 14).toFixed(0)}px">${l.html}</div>`;
		}
		return `<div class="loopmap-wrap"><div class="loopmap" style="width:${total}px;height:${height}px"><svg width="${total}" height="${height}" viewBox="0 0 ${total} ${height}" aria-hidden="true"><g transform="translate(${dx.toFixed(1)},${dy.toFixed(1)})">${svg}</g></svg>${labels}</div></div>`;
	}
	function lineParts(page, meta = {}) {
		const line = page.line;
		const number = meta.number ? String(meta.number) : line.number;
		const color = /^#?[0-9a-f]{6}$/i.test(String(meta.color || "")) ? parseInt(String(meta.color).replace("#", ""), 16) : line.color;
		const extra = meta.infobox && typeof meta.infobox === "object" ? Object.entries(meta.infobox).map(([k, v]) => [esc(k), colorCell(v) || esc(v)]) : [];
		const routes = [...line.routes].sort((a, b) => b.stations.length - a.stations.length);
		const circular = routes[0].circularState && routes[0].circularState !== "NONE";
		const main = {...routes[0], stations: circular ? routes[0].stations : oneWay(routes[0].stations)};
		const lasso = main.stations.lasso || null;
		const count = new Set(main.stations.map(s => s.id)).size;
		const link = stLinkFor(line.dim);
		let length = 0;
		for (let i = 1; i < main.stations.length; i++) length += Math.hypot(main.stations[i].x - main.stations[i - 1].x, main.stations[i].z - main.stations[i - 1].z);
		const others = otherNames(line.name);
		const first = main.stations[0], last = main.stations[main.stations.length - 1];
		// "The Gold Line is a subway line part of the Greenfield Transit Authority": the kind of line from its division
		// (or its history), and the agency that runs it
		const ib = meta.infobox && typeof meta.infobox === "object" ? meta.infobox : {};
		const division = String(ib.Division || "");
		const kindOf = () => {
			const m = /\(([^)]+)\)\s*$/.exec(division);
			if (m) return m[1].toLowerCase();
			if (/subway|underground|metro|heavy rail/i.test(division)) return "subway";
			if (/commuter|overground|regional/i.test(division)) return "commuter rail";
			if (/light rail|tram/i.test(division)) return "light rail";
			const h = /\), an? ([a-z ]+?) line of the/.exec(String(page.body || ""));
			return h ? h[1] : typeLabel(line.type);
		};
		const kind = kindOf();
		const lineName = /\bline$/i.test(mainTitle(line.name)) ? mainTitle(line.name) : `${mainTitle(line.name)} Line`;
		const agency = ib.Operator ? String(ib.Operator) : "";
		const lead = `The <b>${esc(lineName)}</b>${others.length ? ` (${others.map(esc).join(" / ")})` : ""}${number ? `, numbered ${esc(number)},` : ""} is ${/^[aeiou]/i.test(kind) ? "an" : "a"} ${esc(kind)} line ${agency ? `part of ${/authority|company|system|corporation|commission|administration/i.test(agency) ? "the " : ""}${agency} in the [[${config.networkPage}]]` : `of the [[${config.networkPage}]]`}. ` +
			(circular ? `It is a circular line serving ${count} stations.` : lasso ? `It runs from ${link(first)} to a loop through ${link(lasso)}, then back the same way, serving ${count} stations over about ${(length / 1000).toFixed(1)} km.` : `It runs between ${link(first)} and ${link(last)}, serving ${main.stations.length} stations over about ${(length / 1000).toFixed(1)} km.`);
		const box = infobox(mainTitle(line.name), color, [
			[false, bulletImg(mainTitle(line.name), `${mainTitle(line.name)} line bullet`)],
			others.length ? ["Other names", others.map(esc).join("<br>")] : null,
			number ? ["Number", esc(number)] : null,
			["Type", typeLabel(line.type).replace(/^\w/, c => c.toUpperCase())],
			["Color", colorCell(hex(color))],
			...extra,
			[circular ? "Loop via" : lasso ? "Route" : "Termini", circular ? link(first) : lasso ? `${link(first)}<br>loop via ${link(lasso)}` : `${link(first)}<br>${link(last)}`],
			["Stations", String(count)],
			["Length", `${Math.round(length).toLocaleString("en-US")} blocks (${(length / 1000).toFixed(1)} km)`],
			["Dimension", esc(line.dimName)],
		], `Line of the ${esc(config.networkName)}`);
		// a loop is drawn as one: the stations in order, joined back from the last to where the loop starts
		let shown = main.stations;
		let loopFrom = -1;
		if (circular) {
			if (shown.length > 2 && shown[shown.length - 1].id === shown[0].id) shown = shown.slice(0, -1);
			loopFrom = 0;
		} else if (lasso) {
			shown = shown.slice(0, -1); // the loop's start again
			loopFrom = shown.findIndex(s => s.id === lasso.id);
		}
		const loopTo = loopFrom >= 0 && shown.length - 1 - loopFrom >= 2 ? shown.length - 1 : -1;
		let dist = 0;
		const kms = shown.map((s, i) => (dist += i > 0 ? Math.hypot(s.x - shown[i - 1].x, s.z - shown[i - 1].z) : 0));
		const transfersOf = s => {
			const st = net.stations.get(`${line.dim}:${s.id}`);
			return st ? [...st.lines].filter(k => k !== line.key).map(k => net.lines.get(k)) : [];
		};
		// stations linked in the game as connections (a walk to a nearby station): the lines there that this station
		// doesn't already have
		const nearbyOf = s => {
			const st = net.stations.get(`${line.dim}:${s.id}`);
			if (!st) return [];
			const own = new Set([line.key, ...st.lines]);
			const out = [];
			for (const id of st.connections || []) {
				const o = net.stations.get(`${line.dim}:${id}`);
				if (!o || o.id === st.id) continue;
				const ls = [...o.lines].filter(k => !own.has(k)).map(k => net.lines.get(k));
				if (ls.length) out.push({st: o, lines: ls});
			}
			return out;
		};
		const stemEnd = loopTo >= 0 ? loopFrom : shown.length; // stations before the loop
		// express lines: the local line's stations they skip, between each pair of stops, folded away
		// and lines on an express corridor (pages/data/express-corridors.json) where this line passes the other's stops
		const orderOf = l => oneWay([...l.routes].sort((a, b) => b.stations.length - a.stations.length)[0].stations);
		const partners = [];
		if (line.localKey && net.lines.get(line.localKey)) partners.push({line: net.lines.get(line.localKey), own: true});
		for (const pair of corridors) {
			if (!Array.isArray(pair) || !pair.includes(page.title)) continue;
			for (const other of pair) {
				if (other === page.title) continue;
				const op = find(other);
				if (op && op.kind === "line" && op.line.dim === line.dim && !partners.some(x => x.line === op.line)) partners.push({line: op.line, own: false});
			}
		}
		const served = new Set(line.routes.flatMap(r => r.stations.map(s => s.id)));
		const partnerOrders = partners.map(x => ({...x, order: orderOf(x.line)}));
		const skippedBetween = (a, b) => {
			for (const x of partnerOrders) {
				const ia = x.order.findIndex(s => s.id === a.id), ib = x.order.findIndex(s => s.id === b.id);
				if (ia < 0 || ib < 0 || Math.abs(ia - ib) < 2 || (!x.own && Math.abs(ia - ib) > 13)) continue;
				const between = ia < ib ? x.order.slice(ia + 1, ib) : x.order.slice(ib + 1, ia).reverse();
				if (between.some(s => served.has(s.id))) continue;
				// the other line's way between the two must be about as direct as this one's: the same corridor
				const pts = [a, ...between, b];
				let along = 0;
				for (let k = 1; k < pts.length; k++) along += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
				const direct = Math.hypot(b.x - a.x, b.z - a.z);
				if (!x.own && along > 1.6 * direct) continue;
				return {stations: between, by: x.line, own: x.own};
			}
			return null;
		};
		// stated express sections: which displayed stations are in one, and what is skipped after each shared stop
		const sectionNotes = [];
		const inSection = new Set();
		const stated = new Map(); // station id -> {stations, by, to}
		const stName = s => { const st = net.stations.get(`${line.dim}:${s.id}`); return String(st ? st.name : s.name || "").split("|")[0].trim(); };
		for (const sec of expressSections) {
			if (!sec || sec.line !== page.title) continue;
			const lp = find(sec.local);
			if (!lp || lp.kind !== "line") continue;
			const iFrom = shown.findIndex(s => stName(s) === sec.from), iTo = shown.findIndex(s => stName(s) === sec.to);
			if (iFrom < 0 || iTo < 0) continue;
			const span = shown.slice(Math.min(iFrom, iTo), Math.max(iFrom, iTo) + 1);
			span.forEach(s => inSection.add(s.id));
			const localOrder = orderOf(lp.line);
			const shared = span.filter(s => localOrder.some(k => k.id === s.id));
			let total = 0;
			for (let k = 0; k + 1 < shared.length; k++) {
				const a = shared[k], b = shared[k + 1];
				const ia = localOrder.findIndex(x => x.id === a.id), ib = localOrder.findIndex(x => x.id === b.id);
				const between = (ia < ib ? localOrder.slice(ia + 1, ib) : localOrder.slice(ib + 1, ia).reverse()).filter(x => !served.has(x.id));
				total += between.length;
				if (between.length) stated.set(a.id, {stations: between, by: lp.line, to: b});
			}
			sectionNotes.push(`<p class="express-note">◆ Runs <b>express</b> between ${link(shown[Math.min(iFrom, iTo)])} and ${link(shown[Math.max(iFrom, iTo)])}${total ? `, skipping ${total} station${total === 1 ? "" : "s"} served by the ${lineChip(lp.line)} ${esc(mainTitle(lp.line.name))} line` : ""}.</p>`);
		}
		// the platform(s) used at each stop: ▼ going down this list, ▲ coming back up it
		const posOf = new Map();
		shown.forEach((s, i) => { if (!posOf.has(s.id)) posOf.set(s.id, i); });
		const platAt = new Map(); // station id -> {down:Set, up:Set}
		for (const r of [...line.routes, ...line.reverseRoutes]) for (const v of routeVisits(r)) {
			if (!v.platform || !posOf.has(v.id)) continue;
			const here = posOf.get(v.id);
			const other = v.next || (v.i > 0 ? r.stations[v.i - 1] : null);
			if (!other || !posOf.has(other.id)) continue;
			let diff = posOf.get(other.id) - here;
			if (Math.abs(diff) > shown.length / 2 && (circular || lasso)) diff = -diff; // round the end of a loop
			if (!v.next) diff = -diff; // arriving: it came from there
			if (!diff) continue;
			if (!platAt.has(v.id)) platAt.set(v.id, {down: new Set(), up: new Set()});
			platAt.get(v.id)[diff > 0 ? "down" : "up"].add(v.platform);
		}
		const platCell = s => {
			const p = platAt.get(s.id);
			if (!p) return "";
			const d = [...p.down].sort(platSort), u = [...p.up].sort(platSort);
			const name = esc(mainTitle(stName(s)));
			if (d.join() === u.join() || !d.length || !u.length) {
				const all = [...new Set([...d, ...u])].sort(platSort);
				return `<span class="plats" title="Platform ${all.join(", ")} at ${name}">${all.map(x => `<span class="plat">${esc(x)}</span>`).join("")}</span>`;
			}
			return `<span class="plats" title="Toward ${esc(mainTitle(stName(last)))}: platform ${d.join(", ")} · toward ${esc(mainTitle(stName(first)))}: platform ${u.join(", ")}">▼${d.map(x => `<span class="plat">${esc(x)}</span>`).join("")} ▲${u.map(x => `<span class="plat">${esc(x)}</span>`).join("")}</span>`;
		};
		// the route as a table of stations with a routemap column (Wikipedia's BSicon style): the line down the left in its
		// colour, a dot per station (white for an interchange); round a loop, a second column brings the line back up to
		// where the loop starts
		const c = hex(color);
		const loop = loopTo >= 0;
		const loopIds = loop ? shown.slice(loopFrom).map(s => s.id) : [];
		const oneWayLoop = loop && ![...line.routes, ...line.reverseRoutes].some(r => {
			const ids = r.stations.map(s => s.id);
			for (let k = 1; k < ids.length; k++) {
				const a = loopIds.indexOf(ids[k - 1]), b = loopIds.indexOf(ids[k]);
				if (a >= 0 && b >= 0 && (b === a - 1 || (a === 0 && b === loopIds.length - 1))) return true;
			}
			return false;
		});
		const cols = loop ? 2 : 1;
		const stopOf = s => transfersOf(s).length || nearbyOf(s).length ? "int" : "bhf";
		const pad = t => cols === 2 ? (Array.isArray(t) ? t : [t, ""]) : [t];
		const skipRules = [];
		let rows = "";
		const row = (tiles, s, i, cls = "") => {
			const transfers = transfersOf(s);
			return `<tr${cls ? ` class="${cls}"` : ""}><td class="rt-ic" style="width:${cols * BS + 12}px;min-width:${cols * BS + 12}px">${bsCell(pad(tiles), c)}</td><td class="rt-name">${link(s)}</td><td class="rt-tr">${transfers.map(t => lineChip(t)).join(" ")}${nearbyOf(s).map(n => `<div class="rt-osi" title="A short walk to ${esc(mainTitle(n.st.name))}"><span class="rt-walk">↔</span> ${link(n.st)} ${n.lines.map(t => lineChip(t)).join(" ")}</div>`).join("")}</td><td class="rt-plat">${platCell(s)}</td><td class="rt-km">${(kms[i] / 1000).toFixed(1)}</td></tr>`;
		};
		for (let i = 0; i < stemEnd; i++) {
			const s = shown[i];
			const isFirst = i === 0, isLast = i === shown.length - 1 && !loop;
			rows += row([isFirst ? "" : "N", isLast ? "" : "S", stopOf(s)].filter(Boolean).join("+"), s, i, isFirst || isLast ? "rt-end" : "");
			const next = i + 1 < stemEnd ? shown[i + 1] : null;
			const statedSkip = stated.get(s.id);
			const skip = statedSkip ? {...statedSkip, own: false} : next && !(inSection.has(s.id) && inSection.has(next.id)) ? skippedBetween(s, next) : null;
			if (skip && skip.stations.length && !isLast) {
				const n = skip.stations.length;
				const upTo = skip.to && next && skip.to.id !== next.id ? ` before ${link(skip.to)}` : "";
				const label = skip.own ? `Skips ${n} station${n === 1 ? "" : "s"}` : `Express: skips ${n} station${n === 1 ? "" : "s"} served by the ${lineChip(skip.by)} ${esc(mainTitle(skip.by.name))} line${upTo}`;
				// a click on the label shows the stations passed (a checkbox, so it works without scripts)
				const gid = `rt-skip-${i}`;
				skipRules.push(`.route-table:has(#${gid}:checked) tr[data-g="${gid}"]{display:table-row}`, `.route-table:has(#${gid}:checked) label[for="${gid}"]::before{content:"\\25BE  "}`);
				rows += `<tr class="rt-skip"><td class="rt-ic" style="width:${cols * BS + 12}px;min-width:${cols * BS + 12}px">${bsCell(pad("N+S"), c)}</td><td colspan="4"><input type="checkbox" class="rt-toggle" id="${gid}"><label class="rt-skip-label" for="${gid}">${label}</label></td></tr>` +
					skip.stations.map(k => `<tr class="rt-passed" data-g="${gid}"><td class="rt-ic" style="width:${cols * BS + 12}px;min-width:${cols * BS + 12}px">${bsCell(pad("N+S+xhst"), c)}</td><td class="rt-name" colspan="4">${link(k)}</td></tr>`).join("");
			}
		}
		if (loop) {
			// down the main column through every loop station, and back up the second column to the first
			const L = shown.slice(loopFrom);
			// one way round (no route runs the loop the other way): arrows down the stations and up the way back
			const dn = oneWayLoop ? "+adn" : "", up = oneWayLoop ? "+aup" : "";
			L.forEach((s, j) => {
				const i = loopFrom + j;
				if (j === 0) rows += row([[stemEnd > 0 ? "N" : "", "S", "E", stopOf(s)].filter(Boolean).join("+"), "aSW"], s, i, "rt-end");
				else rows += row([`N+S+${stopOf(s)}${dn}`, `N+S${up}`], s, i);
			});
			// round the bottom of the loop and back up to where it starts
			const back = kms[shown.length - 1] + Math.hypot(L[0].x - L[L.length - 1].x, L[0].z - L[L.length - 1].z);
			rows += `<tr class="rt-back"><td class="rt-ic" style="width:${cols * BS + 12}px;min-width:${cols * BS + 12}px">${bsCell([`aNE${dn}`, "aNW"], c)}</td><td class="rt-name" colspan="3"><i>${oneWayLoop ? "One way back up to" : "Back to"} ${link(L[0])}</i></td><td class="rt-km">${(back / 1000).toFixed(1)}</td></tr>`;
		}
		let after = `<h2 id="Route"><span class="mw-headline">Route</span></h2>`;
		after += sectionNotes.join("");
		if (loop && oneWayLoop) {
			const L = shown.slice(loopFrom);
			after += `<p class="rt-caption">&#8635; <b>One-way loop.</b> ${circular ? `Trains run round the loop in one direction only, from ${link(L[0])} through ${link(L[1])} to ${link(L[L.length - 1])} and back to ${link(L[0])}.` : `Trains run from ${link(first)} to ${link(L[0])}, then one way round the loop from ${link(L[1])} to ${link(L[L.length - 1])} and back to ${link(L[0])}.`}</p>`;
		}
		const table = rows ? `${skipRules.length ? `<style>${skipRules.join("")}</style>` : ""}<table class="wikitable route-table"><tr><th class="rt-ic"></th><th>Station</th><th>Connections</th><th>Platforms</th><th>km</th></tr>${rows}</table>` : "";
		if (loop && rows) {
			// a loop is drawn as a loop: the stations round a rounded rectangle (any stem leading off to the left), with
			// the station table folded away underneath
			after += loopMap(shown.slice(loopFrom), shown.slice(0, loopFrom), c, oneWayLoop, s => transfersOf(s), link, s => stName(s));
			// the map already draws the line, so the folded table has no routemap column
			const plain = table.replace(/<t([hd]) class="rt-ic"[^>]*>.*?<\/t\1>/g, "").replace('class="wikitable route-table"', 'class="wikitable route-table rt-plain"');
			after += `<details class="lm-details"><summary>Station details (connections, platforms, distances)</summary>${plain}</details>`;
		} else after += table;
		if (circular) after += `<p><i>Trains run round the loop and back to ${link(first)}.</i></p>`;
		if (lasso) after += `<p><i>After the loop, trains run back to ${link(first)} the same way.</i></p>`;
		if (routes.length > 1) after += `<h2 id="Service_patterns"><span class="mw-headline">Service patterns</span></h2><ul>${[...new Set(routes.map(r => {
			if (r.circularState && r.circularState !== "NONE") return `<li>Round the loop ${String(r.circularState).toUpperCase() === "CLOCKWISE" ? "clockwise" : "anticlockwise"} from ${link(r.stations[0])} (${new Set(r.stations.map(s => s.id)).size} stations)</li>`;
			const w = oneWay(r.stations);
			return `<li>${link(w[0])} – ${link(w[w.length - 1])} (${w.length} stations)</li>`;
		}))].join("")}</ul>`;
		return {box, lead, after};
	}

	function manualInfobox(page, meta) {
		if (!meta.infobox || typeof meta.infobox !== "object") return "";
		const ib = {...meta.infobox};
		const imgSrc = ib.image ? (/^(https?:)?\//.test(ib.image) ? ib.image : "/images/" + ib.image.replace(/^images\//, "")) : null;
		const img = imgSrc ? `<img src="${esc(imgSrc)}" alt="">${ib.caption ? `<div class="ib-caption">${wikiLinks(esc(ib.caption))}</div>` : ""}` : "";
		const color = ib.color ? parseInt(String(ib.color).replace("#", ""), 16) : null;
		const title = ib.title || page.title;
		["image", "caption", "title", "color"].forEach(k => delete ib[k]);
		// route-profile line pages get their line's bullet too
		const profile = /^(.+) line \(route profile\)$/.exec(page.title);
		const bullet = ib.logo ? `<img class="ib-bullet" src="/images/${esc(String(ib.logo).replace(/^images\//, ""))}" alt="">` : profile ? bulletImg(profile[1], `${profile[1]} line bullet`) : "";
		delete ib.logo;
		return infobox(title, color, [bullet ? [false, bullet] : null, img ? [null, img] : null, ...Object.entries(ib).map(([k, v]) => [k, colorCell(v) || wikiLinks(esc(v))])]);
	}

	/** Article HTML. bodyOverride = source text to show instead of the saved one (preview / old revision). */
	function articleHtml(page, {sourceOverride, sectionLinks = true} = {}) {
		let box = "", lead = "", after = "";
		let src = sourceOverride !== undefined ? sourceOverride : page.source;
		const {meta, body} = parseFrontMatter(src || "");
		if (page.kind === "station" || page.kind === "line") {
			({box, lead, after} = page.kind === "station" ? stationParts(page, meta) : lineParts(page, meta));
			box = wikiLinks(box);
		} else {
			box = manualInfobox(page, meta);
		}
		const leadHtml = lead ? `<p>${wikiLinks(lead)}</p>` : "";
		const md = renderMarkdown(body, {sectionLinksFor: sectionLinks && page.title !== config.mainPage ? page.title : null});
		const afterHtml = wikiLinks(after);
		// {{route}} in a line/station page's text places the generated part (route, service patterns) there
		const marker = /<p>\s*\{\{route\}\}\s*<\/p>|\{\{route\}\}/;
		const placed = afterHtml && marker.test(md.html);
		const mdHtml = placed ? md.html.replace(marker, () => afterHtml) : md.html;
		const toc = page.title === config.mainPage ? "" : tocHtml([...(mdHtml + (placed ? "" : afterHtml)).matchAll(/<h([23]) id="([^"]+)"><span class="mw-headline">([^<]+)<\/span>/g)].map(m => ({level: +m[1], id: m[2], text: m[3].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")})));
		const firstHeading = /(<h[23] )/;
		let html = box + leadHtml + (toc && !firstHeading.test(mdHtml) ? toc : "") + mdHtml.replace(firstHeading, (m) => toc ? toc + m : m) + (placed ? "" : afterHtml);
		if (meta.redirect) html = `<div class="mw-redirect"><p>This page redirects to ${wikiLinks(`[[${esc(meta.redirect)}]]`)}.</p></div>` + html;
		html = html.replace(/\{\{network-stats\}\}/g, networkStats()).replace(/\{\{line-list\}\}/g, lineList());
		if (/\{\{counties\}\}/.test(html)) html = html.replace(/<p>\s*\{\{counties\}\}\s*<\/p>|\{\{counties\}\}/g, () => countiesHtml());
		if (/\{\{fare-/.test(html)) html = html.replace(/<p>\s*\{\{fare-zones\}\}\s*<\/p>|\{\{fare-zones\}\}/g, () => fareZonesTable()).replace(/<p>\s*\{\{fare-finder\}\}\s*<\/p>|\{\{fare-finder\}\}/g, () => fareFinder());
		const cats = new Set([...page.categories]);
		for (const c of [].concat(meta.categories || [])) cats.add(c);
		return {html, categories: cats};
	}

	// ---- fares: the zone table and the fare finder on the Fares page
	function zoneStations() {
		const byZone = new Map();
		for (const st of net.stations.values()) {
			const i = stationZoneIndex(st);
			if (i < 0) continue;
			if (!byZone.has(i)) byZone.set(i, []);
			byZone.get(i).push(st);
		}
		return byZone;
	}
	// {{counties}}: each county with its stations (in their own section, so they can be linked to)
	function countiesHtml() {
		const link = name => { const st = [...net.stations.values()].find(x => mainTitle(x.name).toLowerCase() === String(name).toLowerCase()); return st && st.page ? `<a href="${urlOf(st.page.title)}">${esc(mainTitle(st.name))}</a>` : esc(name); };
		return counties.counties.map(c => {
			const zi = fareZones.zones.findIndex(z => z.name === c.name);
			const sts = [...(c.stations || [])].sort((a, b) => a.localeCompare(b));
			return `<h3 id="${esc(slugOf(c.name))}"><span class="mw-headline">${esc(c.name)}</span></h3><p>${sts.length} station${sts.length === 1 ? "" : "s"}${zi >= 0 ? ` · fare zone <a href="${urlOf("Fares")}#${zoneAnchor(c.name)}">${esc(c.name)}</a>` : ""}</p><p class="county-stations">${sts.map(link).join(" · ")}</p>`;
		}).join("");
	}

	function fareZonesTable() {
		if (!fareZones.zones.length) return "";
		const byZone = zoneStations();
		const hub = fareZones.zones.findIndex(z => z.name === "Greenfield County");
		const rows = fareZones.zones.map((z, i) => ({z, i, sts: (byZone.get(i) || []).sort((a, b) => mainTitle(a.name).localeCompare(mainTitle(b.name)))}))
			.filter(r => r.sts.length)
			.sort((a, b) => a.z.name.localeCompare(b.z.name, undefined, {numeric: true}));
		return `<table class="wikitable fare-zones"><tr><th>Zone</th><th>Stations</th><th>Fare from ${hub >= 0 ? `<a href="#${zoneAnchor("Greenfield County")}">Greenfield County</a>` : "Greenfield County"}</th></tr>` +
			rows.map(r => `<tr id="${zoneAnchor(r.z.name)}"><td><span class="fz-swatch" style="background:hsl(${(r.i * 137.508) % 360},70%,45%)"></span> <b>${esc(r.z.name)}</b></td><td>${r.sts.map(st => `<a href="${st.page.url}">${esc(mainTitle(st.name))}</a>`).join(", ")}</td><td class="fz-fare">${hub >= 0 ? "$" + zoneFare(fareZones.zones[hub], r.z) : ""}</td></tr>`).join("") + `</table>`;
	}
	function fareFinder() {
		const byZone = zoneStations(), lineIds = new Map(), lines = [], stations = [];
		const lineOf = key => {
			if (!lineIds.has(key)) {
				const l = net.lines.get(key);
				lineIds.set(key, lines.length);
				lines.push([mainTitle(l.name), lineChip(l, false)]);
			}
			return lineIds.get(key);
		};
		for (const [zi, sts] of byZone) for (const st of sts) {
			const names = String(st.name).split("|").map(n => n.trim()).filter(Boolean);
			stations.push([mainTitle(st.name), names.slice(1).join(" / "), zi, [...st.lines].filter(k => net.lines.has(k)).map(lineOf)]);
		}
		stations.sort((a, b) => a[0].localeCompare(b[0]));
		const data = {stations, zones: fareZones.zones.map(z => [z.name, z.fare || [0, 0, 0]]), lines, from: "Greenfield Union Terminal", to: "Times Square - 42 St"};
		const zoneOpts = [...byZone.keys()].sort((a, b) => fareZones.zones[a].name.localeCompare(fareZones.zones[b].name, undefined, {numeric: true}))
			.map(zi => `<option value="${zi}">${esc(fareZones.zones[zi].name)}</option>`).join("");
		const lineOpts = lines.map((l, i) => [l[0], i]).sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true}))
			.map(([n, i]) => `<option value="${i}">${esc(n)}</option>`).join("");
		const picker = (label, cls) => `<div class="ff-picker ${cls}"><label class="ff-label">${label}</label><div class="ff-field"><input class="ff-input" type="text" autocomplete="off" spellcheck="false" aria-label="${label} station" placeholder="Type a station, line or zone"><span class="ff-picked"></span></div>` +
			`<div class="ff-panel" hidden><div class="ff-tools"><span class="ff-sort" role="group" aria-label="Sort">Sort: <button type="button" data-sort="name" class="on">A-Z</button><button type="button" data-sort="zone">Zone</button><button type="button" data-sort="fare">Fare</button></span>` +
			`<select class="ff-zone-filter" aria-label="Zone"><option value="">All zones</option>${zoneOpts}</select><select class="ff-line-filter" aria-label="Line"><option value="">All lines</option>${lineOpts}</select><span class="ff-count"></span></div><ul class="ff-list" role="listbox"></ul></div></div>`;
		return `<div class="fare-finder">${picker("From", "ff-from")}<button type="button" class="ff-swap" title="Swap From and To" aria-label="Swap From and To">\u21c4</button>${picker("To", "ff-to")}<div class="ff-out" aria-live="polite"></div></div>` +
			`<script type="application/json" id="ff-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script><script src="/assets/farefinder.js" defer></script>`;
	}

	function networkStats() {
		const ix = [...net.stations.values()].filter(s => s.lines.size > 1).length;
		return `<div class="stats"><div><b>${net.lines.size}</b><span>lines</span></div><div><b>${net.stations.size}</b><span>stations</span></div><div><b>${ix}</b><span>interchanges</span></div><div><b>${pages.size}</b><span>articles</span></div></div>`;
	}
	function lineList() {
		const lines = [...net.lines.values()].sort((a, b) => String(a.number || a.name).localeCompare(String(b.number || b.name), undefined, {numeric: true}));
		return lines.length ? `<div class="line-grid">${lines.map(l => `<a href="${l.page.url}">${lineChip(l, false)} ${esc(l.page.title)}</a>`).join("")}</div>`
			: `<p><i>No lines yet - publish the railway map to fill this in.</i></p>`;
	}

	// ----------------------- page chrome -----------------------
	function layout({title, displayTitle, body, page, kind = "article", tab = "read", categories, notice = "", subtitle, scripts = []}) {
		const editable = page && (page.kind === "manual" || page.kind === "station" || page.kind === "line" || page.kind === "missing");
		const exists = page && page.kind !== "missing";
		const tabs = editable ? [
			`<a class="tab ${tab === "read" ? "active" : ""}" href="${urlOf(page.title)}">Read</a>`,
			`<a class="tab ${tab === "edit" ? "active" : ""}" href="${urlOf(page.title, "action=edit")}">${exists && (page.kind !== "station" && page.kind !== "line" || page.source) ? "Edit" : page.kind === "missing" ? "Create" : "Edit"}</a>`,
			`<a class="tab ${tab === "history" ? "active" : ""}" href="${urlOf(page.title, "action=history")}">View history</a>`,
		].join("") : `<span class="tab active">Read</span>`;
		const cats = categories && categories.size ? `<div class="catlinks"><a href="${urlOf("Special:Categories")}">Categories</a>: <ul>${[...categories].sort().map(c => `<li><a href="${urlOf("Category:" + c)}" class="${pages.size && !categoriesMap().has(c) ? "new" : ""}">${esc(c)}</a></li>`).join("")}</ul></div>` : "";
		const nav = (href, t) => `<li><a href="${href}">${t}</a></li>`;
		const personal = canEdit
			? (user ? `<span class="pt-user">${esc(config.editorName || "Editor")}</span><a href="${urlOf("Special:UserLogout")}" data-logout>Log out</a>` : `<a href="${urlOf("Special:UserLogin", "returnto=" + encodeURIComponent(page ? slugOf(page.title) : ""))}">Log in</a>`)
			: "";
		return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - ${esc(config.siteName)}</title>
<script>try{var t=localStorage.getItem("gf-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");document.documentElement.dataset.theme=t}catch(e){}</script>
<link rel="stylesheet" href="/assets/wiki.css?v=20261213-viewer4"><link rel="icon" href="/assets/logo.svg">
</head><body class="${kind}">
<script>(function(){var b=document.body,m=matchMedia("(max-width: 900px)");try{if(localStorage.getItem("gf-nav-hidden")==="1")b.classList.add("nav-hidden")}catch(e){}
function shut(){b.classList.remove("nav-open")}
window.gfNav=function(btn){if(m.matches){var h=btn.closest("header");var s=document.querySelector(".side");if(s&&h)s.style.top=h.getBoundingClientRect().bottom+"px";b.classList.toggle("nav-open")}else{var x=b.classList.toggle("nav-hidden");try{localStorage.setItem("gf-nav-hidden",x?"1":"0")}catch(e){}}btn.setAttribute("aria-expanded",m.matches?b.classList.contains("nav-open"):!b.classList.contains("nav-hidden"))};
document.addEventListener("click",function(e){if(b.classList.contains("nav-open")&&!e.target.closest(".side")&&!e.target.closest(".menu"))shut()});
document.addEventListener("keydown",function(e){if(e.key==="Escape")shut()});
m.addEventListener("change",shut)})()</script>
<header class="top">
 <button class="menu" aria-label="Main menu" aria-controls="gf-side" onclick="gfNav(this)">☰</button>
 <a class="brand" href="/"><img src="/assets/logo.svg" alt="" width="40" height="40"><span><b>${esc(config.siteName)}</b><small>${esc(config.tagline)}</small></span></a>
 <form class="search" action="${urlOf("Special:Search")}" autocomplete="off"><input type="search" name="q" placeholder="Search ${esc(config.siteName)}" aria-label="Search"><button>Search</button><ul class="suggest"></ul></form>
 <div class="personal"><button type="button" class="theme-toggle" title="Dark mode" aria-label="Switch between light and dark mode">☾</button>${personal}</div>
</header>
<div class="wrap">
<nav class="side" id="gf-side"><h3>Main menu</h3><ul>
${nav("/", "Main page")}${nav(urlOf(config.networkPage), "The network")}${nav(urlOf("List of lines"), "Lines")}${nav(urlOf("List of stations"), "Stations")}${nav(urlOf("Special:AllPages"), "All pages")}${nav(urlOf("Special:Categories"), "Categories")}${nav(urlOf("Special:Random"), "Random page")}
</ul><h3>Contribute</h3><ul>
${nav(urlOf("Help:Editing"), "Help")}${nav(urlOf("Special:RecentChanges"), "Recent changes")}${canEdit ? nav(urlOf("Special:CreatePage"), "Create a page") + nav(urlOf("Special:Upload"), "Upload file") : ""}
${config.mapUrl ? nav(config.mapUrl, "Track map") : ""}${nav("/system-map", "System map")}${config.blueMapUrl ? nav(config.blueMapUrl, "World map (3D)") : ""}
</ul></nav>
<main class="content">
<div class="tabs"><span class="tab active">${kind === "special" ? "Special page" : "Article"}</span><span class="spacer"></span>${tabs}</div>
<h1 class="firstHeading">${displayTitle || esc(title)}</h1>
${subtitle !== undefined ? subtitle : kind === "special" ? "" : `<div class="siteSub">From ${esc(config.siteName)}, ${esc(config.tagline)}</div>`}
${notice}
<div class="body">${body}</div>
${cats}
</main></div>
<footer class="foot">${esc(config.siteName)} is a fan wiki about the Minecraft world ${esc(config.worldName)}; it is not affiliated with Wikipedia or the Wikimedia Foundation.</footer>
<script src="/assets/wiki.js?v=20261213-viewer4" defer></script>${scripts.map(s => `<script src="${s}" defer></script>`).join("")}
</body></html>`;
	}
	let catCache = null;
	const categoriesMap = () => catCache || (catCache = categories);

	function viewPage(title, opts = {}) {
		const page = find(title);
		if (!page) return null;
		if (page.kind === "list") return listPage(page);
		const {html, categories: cats} = articleHtml(page, opts);
		const editHint = (page.kind === "station" || page.kind === "line") && !page.source && canEdit
			? "" : "";
		return layout({title: page.title, body: html + editHint, page, categories: cats, notice: opts.notice || ""});
	}

	function missingPage(title) {
		const t = cleanTitle(title);
		const page = {title: t, kind: "missing", url: urlOf(t)};
		const similar = [...pages.values()].filter(p => p.title.toLowerCase().includes(t.toLowerCase().slice(0, 4))).slice(0, 8);
		return layout({title: t, page, body: `<p><b>${esc(config.siteName)} does not have an article with this exact name.</b></p>` +
				(canEdit ? `<ul><li><a href="${urlOf(t, "action=edit")}" class="new">Start the article ${esc(t)}</a></li></ul>` : "") +
				(similar.length ? `<p>Pages with similar names:</p><ul>${similar.map(p => `<li><a href="${p.url}">${esc(p.title)}</a></li>`).join("")}</ul>` : ""),
			subtitle: ""});
	}

	function listPage(page) {
		if (page.title === "List of lines") {
			const lines = [...net.lines.values()].sort((a, b) => String(a.number || a.name).localeCompare(String(b.number || b.name), undefined, {numeric: true}));
			const body = `<p>All ${lines.length} lines of the ${wikiLinks(`[[${config.networkPage}]]`)}.</p><table class="wikitable sortable"><thead><tr><th>Line</th><th>Name</th><th>Type</th><th>From</th><th>To</th><th>Stations</th></tr></thead><tbody>` +
				lines.map(l => {
					const r0 = [...l.routes].sort((a, b) => b.stations.length - a.stations.length)[0];
					const r = {stations: r0.circularState && r0.circularState !== "NONE" ? r0.stations : oneWay(r0.stations)};
					const end = s => wikiLinks(stLinkFor(l.dim)(s));
					return `<tr><td>${lineChip(l)}</td><td><a href="${l.page.url}">${esc(l.page.title)}</a></td><td>${typeLabel(l.type)}</td><td>${end(r.stations[0])}</td><td>${r.stations.lasso ? "Loop via " + end(r.stations.lasso) : end(r.stations[r.stations.length - 1])}</td><td>${new Set(r.stations.map(s => s.id)).size}</td></tr>`;
				}).join("") + `</tbody></table>`;
			return layout({title: page.title, body, page, categories: page.categories});
		}
		const stations = [...net.stations.values()].sort((a, b) => a.page.title.localeCompare(b.page.title));
		const body = `<p>All ${stations.length} stations, sortable by any column.</p><table class="wikitable sortable"><thead><tr><th>Station</th><th>Other names</th><th>Lines</th><th>X</th><th>Z</th></tr></thead><tbody>` +
			stations.map(s => `<tr><td><a href="${s.page.url}">${esc(s.page.title)}</a>${isAirport(s.name) ? " " + PLANE : ""}</td><td>${otherNames(s.name).map(esc).join(" / ")}</td><td>${[...s.lines].map(k => lineChip(net.lines.get(k))).join(" ")}</td><td>${s.x}</td><td>${s.z}</td></tr>`).join("") + `</tbody></table>`;
		return layout({title: page.title, body, page, categories: page.categories});
	}

	function categoryPage(name) {
		const members = (categories.get(name) || []).sort((a, b) => a.title.localeCompare(b.title));
		const descPage = find("Category:" + name);
		const desc = descPage ? articleHtml(descPage, {sectionLinks: false}).html : "";
		return layout({title: "Category:" + name, kind: "special", page: descPage,
			body: desc + (members.length ? `<h2>Pages in category "${esc(name)}"</h2><p>The following ${members.length} page${members.length === 1 ? " is" : "s are"} in this category.</p><ul class="columns">${members.map(p => `<li><a href="${p.url}">${esc(p.title)}</a></li>`).join("")}</ul>` : `<p>This category is empty.</p>`)});
	}

	// ----------------------- the track map (full-screen viewer, assets/trackmap.js) -----------------------
	function trackMapPage() {
		const links = [];
		for (const st of net.stations.values()) links.push([st.dim, st.name, st.page.url]);
		for (const line of net.lines.values()) links.push([line.dim, "\u0001" + line.name, line.page.url]);
		// fare zones (station middle) and platform numbers (platform middle, in the colour of a line stopping there)
		const platforms = [], seenPlat = new Set();
		const zoneDims = new Set();
		for (const st of net.stations.values()) if (String(st.dimName || "").toLowerCase().includes(fareZones.dim || "overworld")) zoneDims.add(st.dim);
		const zones = {dims: [...zoneDims], cell: fareZones.cell || 64, names: fareZones.zones.map(z => z.name), labels: fareZones.zones.map(z => z.label || null), rects: fareZones.rects};
		for (const l of net.lines.values()) for (const r of [...l.routes, ...l.reverseRoutes]) for (const s of r.stations || []) {
			const name = String(s.name || "").trim();
			const k = `${l.dim}|${s.x}|${s.z}|${name}`;
			if (name && !seenPlat.has(k)) {
				seenPlat.add(k);
				platforms.push([l.dim, s.x, s.z, name, lineHex(l)]);
			}
			for (const g of (net.freeTrackByRoute && net.freeTrackByRoute.get(String(r.id || "").toUpperCase())) || []) {
				if (Math.abs(g.at[0] - s.x) > 1 || Math.abs(g.at[1] - s.y) > 1 || Math.abs(g.at[2] - s.z) > 1) continue;
				for (const a of g.alts) {
					const an = String(a[3] || "").trim();
					const ak = `${l.dim}|${a[0]}|${a[2]}|${an}`;
					if (an && !seenPlat.has(ak)) {
						seenPlat.add(ak);
						platforms.push([l.dim, a[0], a[2], an, lineHex(l)]);
					}
				}
			}
		}
		const stationLines = [];
		for (const st of net.stations.values()) {
			const lnames = [...st.lines].map(k => net.lines.get(k)?.name).filter(Boolean);
			if (lnames.length) stationLines.push([st.dim, st.name, lnames]);
		}
		return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<script>try{document.documentElement.dataset.theme=localStorage.getItem("gf-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")}catch(e){}</script>
<title>Track map - ${esc(config.siteName)}</title>
<link rel="stylesheet" href="/assets/trackmap.css?v=2"><link rel="icon" href="/assets/logo.svg">
</head><body>
<header class="tm-top">
 <a class="tm-brand" href="/"><img src="/assets/logo.svg" alt="" width="28" height="28"><b>${esc(config.siteName)}</b></a>
 <span class="tm-title">Track map</span>
 <form class="tm-search" autocomplete="off"><input type="search" placeholder="Find a station or line" aria-label="Find a station or line"><ul class="tm-suggest"></ul></form>
 <select class="tm-dim" aria-label="Dimension" hidden></select>
 <span class="tm-updated"></span>
</header>
<div class="tm-map"><canvas></canvas><div class="tm-tip" hidden></div>
 <div class="tm-controls"><button data-zoom="1" title="Zoom in">+</button><button data-zoom="-1" title="Zoom out">−</button><button data-fit title="Show everything">⤢</button><button data-theme class="tm-theme" title="Dark mode">☾</button></div>
 <div class="tm-legend"><label><input type="checkbox" data-opt="unused" checked><span class="sw sw-unused"></span> Tracks with no line</label><label><input type="checkbox" data-opt="sidings" checked><span class="sw sw-siding"></span> Sidings (line colour)</label><label><input type="checkbox" data-opt="labels" checked> Station names</label><label><input type="checkbox" data-opt="platforms" checked> Platform numbers</label><label><input type="checkbox" data-opt="arrows" checked><span class="sw-arrow" aria-hidden="true">➤</span> Direction of travel</label><label><input type="checkbox" data-opt="zones"> Fare zones</label><button type="button" class="tm-legend-toggle" aria-expanded="true" title="Hide or show the key">Hide</button><span class="tm-coords"></span></div>
 <div class="tm-status">Loading the track map…</div>
</div>
<script>window.GF_LINKS=${JSON.stringify(links).replace(/</g, "\\u003c")};window.GF_ZONES=${JSON.stringify(zones).replace(/</g, "\\u003c")};window.GF_PLATFORMS=${JSON.stringify(platforms).replace(/</g, "\\u003c")};window.GF_STATION_LINES=${JSON.stringify(stationLines).replace(/</g, "\\u003c")};</script>
<script src="/assets/trackmap.js?v=2" defer></script>
</body></html>`;
	}

	return {
		pages, find, net, trackMapPage, categories, config,
		esc, urlOf, slugOf, cleanTitle, pathFromTitle, fmtDate, fmtDateTime,
		layout, viewPage, missingPage, categoryPage, articleHtml, renderMarkdown, wikiLinks,
		searchIndex: () => [...pages.values()].filter(p => !(p.meta && p.meta.redirect)).sort((a, b) => a.title.localeCompare(b.title)).map(p => ({t: p.title, u: p.url, k: p.meta && p.meta.redirect ? "redirect" : p.kind})),
	};
}

/**
 * Lines (and depots) renamed in the game after the last track-map upload: pages/data/line-renames.json,
 * [{"from": "Zulu (ZU)", "to": "Yankee (YK)", "number": "YK", "color": "#54FF8A"}, {"from": "Zulu Yard", "to": "Yankee Yard"}].
 * Applied to the uploaded data as it is read, so the wiki, track map and system map use the new names straight away.
 * Once the game uploads data with the new names nothing matches any more and this does nothing.
 */
function applyLineRenames(data, renames) {
	if (!data || !Array.isArray(renames) || !renames.length) return data;
	const byName = new Map();
	for (const r of renames) {
		if (r && r.from && r.to) byName.set(String(r.from), {to: String(r.to), number: r.number, color: /^#?[0-9a-f]{6}$/i.test(String(r.color || "")) ? parseInt(String(r.color).replace("#", ""), 16) : null});
	}
	const walk = node => {
		if (Array.isArray(node)) {
			// [name, color] pairs (the track map's line list)
			if (node.length === 2 && typeof node[0] === "string" && typeof node[1] === "number" && byName.has(node[0])) {
				const r = byName.get(node[0]);
				node[0] = r.to;
				if (r.color !== null) node[1] = r.color;
				return;
			}
			for (let i = 0; i < node.length; i++) {
				if (typeof node[i] === "string" && byName.has(node[i])) node[i] = byName.get(node[i]).to;
				else if (node[i] && typeof node[i] === "object") walk(node[i]);
			}
			return;
		}
		if (node && typeof node === "object") {
			if (typeof node.name === "string" && byName.has(node.name) && Array.isArray(node.stations)) {
				const r = byName.get(node.name);
				node.name = r.to;
				if (r.number) node.number = String(r.number);
				if (r.color !== null && typeof node.color === "number") node.color = r.color;
			}
			for (const k of Object.keys(node)) {
				const v = node[k];
				if (k === "name" && typeof v === "string" && byName.has(v) && !Array.isArray(node.stations)) continue; // a station or other thing that happens to share the name
				if (v && typeof v === "object") walk(v);
			}
		}
	};
	walk(data);
	return data;
}

module.exports = {loadMarked, applyLineRenames, createWiki, mainTitle, otherNames, isAirport, parseFrontMatter, splitSections, getSection, replaceSection, pathFromTitle, titleFromPath, cleanTitle, slugOf, urlOf, esc};
