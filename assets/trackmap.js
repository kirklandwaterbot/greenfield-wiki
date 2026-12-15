// Transitica Wiki track map: the physical track layout of the world, uploaded by the game every time the world closes.
// Pan by dragging, zoom with the wheel / pinch / buttons. Tracks are drawn in the colours of the lines that run on them
// (side by side where lines share a track); grey tracks have no line, dashed ones are sidings, outlined ones are platforms.
"use strict";
(() => {
	const $ = s => document.querySelector(s);
	const canvas = $(".tm-map canvas");
	const ctx = canvas.getContext("2d");
	const tip = $(".tm-tip");
	const status = $(".tm-status");
	const dimSelect = $(".tm-dim");
	const coords = $(".tm-coords");
	const searchInput = $(".tm-search input");
	const suggest = $(".tm-suggest");
	const opts = {unused: true, sidings: true, labels: true, platforms: true, arrows: true, zones: false};
	// fare zones and platform numbers, from the wiki (per dimension)
	const fz = window.GF_ZONES && !Array.isArray(window.GF_ZONES) ? window.GF_ZONES : {dims: [], names: [], rects: []}, platList = window.GF_PLATFORMS || [];
	const zoneColor = z => `hsl(${(z * 137.508) % 360}, 70%, ${themeName === "dark" ? 58 : 45}%)`;
	// light / dark themes for the canvas (the page's own colours switch with [data-theme] in trackmap.css)
	const THEMES = {
		light: {bg: "#f7f7f4", grid: "rgba(0,0,0,.055)", gridText: "rgba(0,0,0,.35)", stFill: "rgba(0,0,0,.045)", stStroke: "rgba(0,0,0,.14)",
			stHoverFill: "rgba(51,102,204,.14)", stHoverStroke: "rgba(51,102,204,.6)", unused: "#959aa0", siding: "#8f959b", platform: "#222",
			halo: "rgba(255,255,255,.92)", text: "#111", textOther: "#444", dotFill: "#fff", dotStroke: "#222", hoverTrack: "rgba(255,255,255,.85)",
			casing: "rgba(0,0,0,.55)", casingFor: (lum, sat) => lum > 0.62 || (sat < 0.15 && lum > 0.12)},
		dark: {bg: "#15181c", grid: "rgba(255,255,255,.06)", gridText: "rgba(255,255,255,.4)", stFill: "rgba(255,255,255,.05)", stStroke: "rgba(255,255,255,.16)",
			stHoverFill: "rgba(110,160,255,.18)", stHoverStroke: "rgba(110,160,255,.7)", unused: "#8a9099", siding: "#6f767e", platform: "#e8eaed",
			halo: "rgba(21,24,28,.9)", text: "#f1f3f5", textOther: "#c3c7cc", dotFill: "#15181c", dotStroke: "#e8eaed", hoverTrack: "rgba(0,0,0,.6)",
			casing: "rgba(255,255,255,.6)", casingFor: (lum, sat) => lum < 0.22},
	};
	let themeName = "light";
	try { themeName = localStorage.getItem("gf-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch (e) { /* storage off */ }
	let T = THEMES[themeName] || THEMES.light;
	const luminance = c => {
		const v = parseInt(String(c).replace("#", ""), 16) || 0;
		const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
		return 0.2126 * f((v >> 16) & 255) + 0.7152 * f((v >> 8) & 255) + 0.0722 * f(v & 255);
	};
	const lumCache = new Map();
	const lum = c => { if (!lumCache.has(c)) lumCache.set(c, luminance(c)); return lumCache.get(c); };
	const sat = c => {
		const v = parseInt(String(c).replace("#", ""), 16) || 0, r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
		const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
		return mx ? (mx - mn) / mx : 0;
	};
	const needsCasing = c => T.casingFor(lum(c), sat(c));
	function applyTheme(name) {
		themeName = THEMES[name] ? name : "light";
		T = THEMES[themeName];
		document.documentElement.dataset.theme = themeName;
		const b = document.querySelector(".tm-theme");
		if (b) { b.textContent = themeName === "dark" ? "☀" : "☾"; b.title = themeName === "dark" ? "Light mode" : "Dark mode"; }
		try { localStorage.setItem("gf-theme", themeName); } catch (e) { /* storage off */ }
	}
	const links = new Map((window.GF_LINKS || []).map(([d, n, u]) => [`${d}|${n}`, u]));
	const stationLinesFallback = new Map((window.GF_STATION_LINES || []).map(([d, n, ls]) => [`${d}|${n}`, ls]));

	let data = null; // whole upload
	let dim = null; // current dimension, decoded
	let view = {x: 0, z: 0, s: 0.05}; // centre in blocks, pixels per block
	let dpr = 1, W = 0, H = 0;
	let highlight = null; // line index to emphasise
	let hover = null;
	let pending = false;

	const hex = c => "#" + (c & 0xffffff).toString(16).padStart(6, "0");
	const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"}[c]));
	const mainName = s => String(s).split("|")[0].trim() || String(s);
	// airport stations get a plane after their name
	const isAirport = s => String(s).split("|").map(n => n.trim()).some(n => /\bairport\b|空港|공항|机场|機場|аэропорт/i.test(n) && !/fuel farm|cargo/i.test(n) || /^[A-Z]{2,4} Terminal \d+$/.test(n));
	const otherNames = s => String(s).split("|").slice(1).map(x => x.trim()).filter(Boolean);

	// ------------------------------------------------------------------ data
	function decode(d) {
		const lines = d.lines.map(([name, color], i) => ({i, name, color: hex(color), bbox: [Infinity, Infinity, -Infinity, -Infinity], tracks: 0}));
		const tracks = [];
		const CELL = 64;
		const grid = new Map();
		const all = [Infinity, Infinity, -Infinity, -Infinity];
		for (const [flags, y, lineIdx, c, sidingIdx, depotIdx] of d.tracks) {
			const n = c.length / 2;
			if (n < 2) continue;
			const pts = new Float32Array(c.length);
			let x = 0, z = 0;
			let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
			for (let i = 0; i < c.length; i += 2) {
				x += c[i];
				z += c[i + 1];
				const X = x / 2, Z = z / 2;
				pts[i] = X;
				pts[i + 1] = Z;
				if (X < minX) minX = X;
				if (X > maxX) maxX = X;
				if (Z < minZ) minZ = Z;
				if (Z > maxZ) maxZ = Z;
			}
			// unit normals per vertex (average of neighbouring segments) for drawing lines side by side
			const nrm = new Float32Array(c.length);
			for (let i = 0; i < n; i++) {
				const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
				let dx = pts[b * 2] - pts[a * 2], dz = pts[b * 2 + 1] - pts[a * 2 + 1];
				const l = Math.hypot(dx, dz) || 1;
				nrm[i * 2] = -dz / l;
				nrm[i * 2 + 1] = dx / l;
			}
			// side-by-side lines keep the same side on every piece of track whichever way the piece was built: normals point
			// to the same side for every track running the same general way; cut away from N-S, E-W and 45° axes so slight
			// bends along cardinal or diagonal tracks never flip stripe order
			{
				const ddx = pts[c.length - 2] - pts[0], ddz = pts[c.length - 1] - pts[1];
				const ang = Math.atan2(ddz, ddx);
				if (ang < -Math.PI * 0.375 || ang >= Math.PI * 0.625) for (let i = 0; i < nrm.length; i++) nrm[i] = -nrm[i];
			}
			// line indices; a negative one, -(i + 1), is a line that only sometimes runs here (a free track at a station)
			// sort stably so shared tracks always draw their stripes in the same order on every piece
			const regular = [...new Set(lineIdx.map(i => i < 0 ? -i - 1 : i))].sort((a, b) => a - b);
			const freeOnly = [...new Set(lineIdx.filter(i => i < 0).map(i => -i - 1))].sort((a, b) => a - b);
			const t = {id: tracks.length, platform: !!(flags & 1), siding: !!(flags & 2), dir: flags & 12, sidingLines: (sidingIdx || []).filter(i => i >= 0), sidingNamed: (sidingIdx || []).filter(i => i < 0).map(i => -i - 1), depot: depotIdx != null && d.depots ? d.depots[depotIdx] : null, y, lines: regular, free: [], freeInfo: freeOnly, pts, nrm, bbox: [minX, minZ, maxX, maxZ], len: 0};
			for (let i = 2; i < pts.length; i += 2) t.len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
			tracks.push(t);
			all[0] = Math.min(all[0], minX);
			all[1] = Math.min(all[1], minZ);
			all[2] = Math.max(all[2], maxX);
			all[3] = Math.max(all[3], maxZ);
			for (const li of [...regular, ...free]) {
				const L = lines[li];
				if (!L) continue;
				L.tracks++;
				L.bbox = [Math.min(L.bbox[0], minX), Math.min(L.bbox[1], minZ), Math.max(L.bbox[2], maxX), Math.max(L.bbox[3], maxZ)];
			}
			for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
				for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
					const k = gx + "," + gz;
					if (!grid.has(k)) grid.set(k, []);
					grid.get(k).push(t.id);
				}
			}
		}
		const stations = d.stations.map(([name, x0, z0, x1, z1, color]) => ({name, x0, z0, x1, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, color: hex(color), size: (x1 - x0) * (z1 - z0)}))
			.filter(s => s.x1 > s.x0 && s.z1 > s.z0 && (s.x1 - s.x0) < 5000 && (s.z1 - s.z0) < 5000);
		// how many lines stop at each station (for label priority)
		const lineIndexByName = new Map(lines.map(L => [L.name, L.i]));
		for (const s of stations) {
			const set = new Set();
			for (const id of near(grid, CELL, s.x0, s.z0, s.x1, s.z1)) {
				const t = tracks[id];
				if (t.platform && t.bbox[2] >= s.x0 && t.bbox[0] <= s.x1 && t.bbox[3] >= s.z0 && t.bbox[1] <= s.z1) t.lines.forEach(l => set.add(l));
			}
			if (!set.size) {
				for (const ln of stationLinesFallback.get(`${d.index}|${s.name}`) || []) {
					if (lineIndexByName.has(ln)) set.add(lineIndexByName.get(ln));
				}
			}
			s.lines = [...set].sort((a, b) => a - b);
		}
		stations.sort((a, b) => b.lines.length - a.lines.length || b.size - a.size);
		// precompute platform colour lookup and grouped platform badges (merges stacked multi-level badges at the same x,z)
		const platColorAt = new Map();
		for (const [di, x, z, name, color] of platList) if (di === d.index) platColorAt.set(`${x},${z}`, color);
		const rawPlatforms = (d.platforms || []).map(([x, y, z, name]) => ({x, y, z, name: String(name || "").trim()})).filter(p => p.name);
		const srcSpots = rawPlatforms.length ? rawPlatforms.map(p => [p.x, p.z, p.name]) : platList.filter(e => e[0] === d.index).map(e => [e[1], e[2], e[3]]);
		const platBadges = [];
		for (const [x, z, name] of srcSpots) {
			let color = platColorAt.get(`${x},${z}`);
			if (!color) for (let dx = -2; dx <= 2 && !color; dx++) for (let dz = -2; dz <= 2 && !color; dz++) color = platColorAt.get(`${x + dx},${z + dz}`);
			const existing = platBadges.find(b => Math.abs(b.x - x) <= 1.5 && Math.abs(b.z - z) <= 1.5);
			if (existing) {
				if (!existing.names.includes(name)) existing.names.push(name);
				if (!existing.color && color) existing.color = color;
			} else {
				platBadges.push({x, z, names: [name], color: color || null});
			}
		}
		for (const b of platBadges) {
			b.names.sort((a, c) => String(a).localeCompare(String(c), "en", {numeric: true, sensitivity: "base"}));
			b.label = b.names.join("/");
		}
		return {index: d.index, name: d.dimension, lines, tracks, grid, CELL, stations, platforms: rawPlatforms, platBadges, bbox: all};
	}

	function near(grid, CELL, x0, z0, x1, z1) {
		const out = new Set();
		for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) {
			for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
				const list = grid.get(gx + "," + gz);
				if (list) for (const id of list) out.add(id);
			}
		}
		return out;
	}

	// ------------------------------------------------------------------ view
	function resize() {
		dpr = window.devicePixelRatio || 1;
		const r = canvas.parentElement.getBoundingClientRect();
		W = r.width;
		H = r.height;
		canvas.width = Math.round(W * dpr);
		canvas.height = Math.round(H * dpr);
		canvas.style.width = W + "px";
		canvas.style.height = H + "px";
		draw();
	}
	const toScreen = (x, z) => [(x - view.x) * view.s + W / 2, (z - view.z) * view.s + H / 2];
	const toWorld = (px, py) => [(px - W / 2) / view.s + view.x, (py - H / 2) / view.s + view.z];
	const clampScale = s => Math.min(24, Math.max(0.004, s));

	function fit(b, pad = 40) {
		if (!b || !(b[2] > b[0])) return;
		view.x = (b[0] + b[2]) / 2;
		view.z = (b[1] + b[3]) / 2;
		view.s = clampScale(Math.min((W - pad * 2) / Math.max(10, b[2] - b[0]), (H - pad * 2) / Math.max(10, b[3] - b[1])));
		draw();
	}

	function zoomAt(px, py, factor) {
		const [wx, wz] = toWorld(px, py);
		view.s = clampScale(view.s * factor);
		view.x = wx - (px - W / 2) / view.s;
		view.z = wz - (py - H / 2) / view.s;
		draw();
	}

	let hashTimer = 0;
	function saveHash() {
		clearTimeout(hashTimer);
		hashTimer = setTimeout(() => {
			if (!dim) return;
			const h = `#${dim.index}/${Math.round(view.x)}/${Math.round(view.z)}/${+view.s.toPrecision(3)}${highlight != null ? "/" + encodeURIComponent(dim.lines[highlight].name) : ""}`;
			history.replaceState(null, "", h);
		}, 250);
	}

	// ------------------------------------------------------------------ drawing
	function draw() {
		if (pending) return;
		pending = true;
		requestAnimationFrame(render);
	}

	// One stripe per colour: lines of the same colour on a track (Green and Green Express) share one stripe
	function stripes(t) {
		if (t._stripes && t._stripesFor === t.lines) return t._stripes;
		const out = [];
		for (const i of t.lines) {
			const color = dim.lines[i].color;
			let band = out.find(b => b.color === color);
			if (!band) out.push(band = {color, lines: []});
			band.lines.push(i);
		}
		t._stripes = out; t._stripesFor = t.lines;
		return out;
	}

	// fare zone fills and outlines, built once per dimension in world coordinates from the zone rectangles
	const zoneShapesCache = new Map();
	function zoneShapes(dimIndex) {
		if (zoneShapesCache.has(dimIndex)) return zoneShapesCache.get(dimIndex);
		const C = fz.cell || 64, cellZone = new Map(), fill = new Map(), edge = new Map();
		for (const [x1, z1, x2, z2, zi] of fz.rects) {
			if (!fill.has(zi)) fill.set(zi, new Path2D());
			fill.get(zi).rect(x1, z1, x2 - x1, z2 - z1);
			for (let x = x1; x < x2; x += C) for (let z = z1; z < z2; z += C) cellZone.set(x + "," + z, zi);
		}
		// an edge wherever the cell next door is empty or in another zone (drawn by each side's zone)
		for (const [k, zi] of cellZone) {
			const [x, z] = k.split(",").map(Number);
			if (!edge.has(zi)) edge.set(zi, new Path2D());
			const p = edge.get(zi), inset = C * 0.02;
			if (cellZone.get(x + "," + (z - C)) !== zi) { p.moveTo(x, z + inset); p.lineTo(x + C, z + inset); }
			if (cellZone.get(x + "," + (z + C)) !== zi) { p.moveTo(x, z + C - inset); p.lineTo(x + C, z + C - inset); }
			if (cellZone.get((x - C) + "," + z) !== zi) { p.moveTo(x + inset, z); p.lineTo(x + inset, z + C); }
			if (cellZone.get((x + C) + "," + z) !== zi) { p.moveTo(x + C - inset, z); p.lineTo(x + C - inset, z + C); }
		}
		const shaped = {fill, edge};
		zoneShapesCache.set(dimIndex, shaped);
		return shaped;
	}

	function trackPath(path, t, offset) {
		const p = t.pts, nr = t.nrm, s = view.s, ox = W / 2 - view.x * s, oz = H / 2 - view.z * s;
		const step = s < 0.03 && p.length > 4 ? Math.max(2, Math.floor(0.6 / (s * 8)) * 2) : 2; // fewer points when far out
		for (let i = 0; i < p.length; i += step) {
			const j = i + step >= p.length ? p.length - 2 : i;
			const x = p[j] * s + ox + nr[j] * offset, y = p[j + 1] * s + oz + nr[j + 1] * offset;
			if (i === 0) path.moveTo(x, y);
			else path.lineTo(x, y);
			if (j === p.length - 2) break;
		}
	}

	function render() {
		pending = false;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.fillStyle = T.bg;
		ctx.fillRect(0, 0, W, H);
		if (!dim) return;
		const s = view.s;
		const [vx0, vz0] = toWorld(-20, -20), [vx1, vz1] = toWorld(W + 20, H + 20);
		drawGrid(vx0, vz0, vx1, vz1);

		// fare zones: the ground near each zone's tracks, tinted in the zone's colour, with a line where zones meet
		if (opts.zones && fz.dims.includes(dim.index)) {
			const z = zoneShapes(dim.index);
			ctx.save();
			ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (W / 2 - view.x * s), dpr * (H / 2 - view.z * s));
			ctx.globalAlpha = themeName === "dark" ? 0.2 : 0.16;
			for (const [zi, path] of z.fill) { ctx.fillStyle = zoneColor(zi); ctx.fill(path); }
			ctx.globalAlpha = themeName === "dark" ? 0.8 : 0.7;
			ctx.lineWidth = 1.6 / s;
			ctx.lineCap = "square";
			for (const [zi, path] of z.edge) { ctx.strokeStyle = zoneColor(zi); ctx.stroke(path); }
			ctx.restore();
		}

		const w = Math.min(12, Math.max(1.6, s * 1.5)); // width of one line on a track, in pixels
		const visible = [];
		for (const t of dim.tracks) {
			const b = t.bbox;
			if (b[2] < vx0 || b[0] > vx1 || b[3] < vz0 || b[1] > vz1) continue;
			visible.push(t);
		}

		// station areas
		if (s > 0.12) {
			ctx.lineWidth = 1;
			for (const st of dim.stations) {
				if (st.x1 < vx0 || st.x0 > vx1 || st.z1 < vz0 || st.z0 > vz1) continue;
				const [x0, y0] = toScreen(st.x0, st.z0), [x1, y1] = toScreen(st.x1, st.z1);
				ctx.fillStyle = st === hover ? T.stHoverFill : T.stFill;
				ctx.strokeStyle = st === hover ? T.stHoverStroke : T.stStroke;
				roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(8, (x1 - x0) / 4, (y1 - y0) / 4));
				ctx.fill();
				ctx.stroke();
			}
		}

		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		const dimmed = highlight != null;
		// tracks without a line, and sidings
		const grey = new Path2D(), sidings = new Path2D(), lineSidings = new Map(); // sidings of a line: dashed in its colour
		let nGrey = 0, nSide = 0;
		for (const t of visible) {
			if (t.lines.length || t.free.length) continue;
			if (t.siding) {
				if (!opts.sidings) continue;
				const own = t.sidingLines.length ? t.sidingLines : t.sidingNamed, L = own.length ? dim.lines[own[0]] : null;
				if (L) {
					// a yard with no trains assigned yet (only its name says which line): paler
					const key = (dimmed && !own.includes(highlight) ? "d" : t.sidingLines.length ? "" : "p") + L.color;
					if (!lineSidings.has(key)) lineSidings.set(key, new Path2D());
					trackPath(lineSidings.get(key), t, 0);
					continue;
				}
				trackPath(sidings, t, 0);
				nSide++;
			} else {
				if (!opts.unused && !t.platform) continue;
				trackPath(grey, t, 0);
				nGrey++;
			}
		}
		ctx.globalAlpha = dimmed ? 0.35 : 1;
		if (nGrey) {
			// tracks with no line are dotted and thinner, so they never look like a grey line such as Silver or Gray
			ctx.strokeStyle = T.unused;
			ctx.lineWidth = Math.max(1.8, w * 0.6);
			ctx.setLineDash([0.01, Math.max(3, w * 1.4)]);
			ctx.stroke(grey);
			ctx.setLineDash([]);
		}
		if (nSide) {
			ctx.strokeStyle = T.siding;
			ctx.lineWidth = Math.max(1, w * 0.8);
			ctx.setLineDash([Math.max(3, w * 2), Math.max(2, w * 1.5)]);
			ctx.stroke(sidings);
			ctx.setLineDash([]);
		}
		for (const [key, path] of lineSidings) {
			ctx.globalAlpha = key[0] === "d" ? 0.25 : key[0] === "p" ? 0.5 : 1;
			ctx.strokeStyle = key[0] === "d" || key[0] === "p" ? key.slice(1) : key;
			ctx.lineWidth = Math.max(1.4, w * 0.9);
			ctx.setLineDash([Math.max(3, w * 2), Math.max(2, w * 1.5)]);
			ctx.stroke(path);
			ctx.setLineDash([]);
		}
		ctx.globalAlpha = dimmed ? 0.35 : 1;

		// free tracks: lines that only sometimes use the track, dashed in the line's colour
		const freeByColor = new Map();
		for (const t of visible) {
			if (t.lines.length || !t.free.length) continue;
			const cols = [...new Set(t.free.map(i => dim.lines[i].color))];
			cols.forEach((c, k) => {
				const key = (dimmed && !t.free.some(i => i === highlight && dim.lines[i].color === c) ? "d" : "") + c;
				if (!freeByColor.has(key)) freeByColor.set(key, new Path2D());
				trackPath(freeByColor.get(key), t, (k - (cols.length - 1) / 2) * w);
			});
		}
		if (freeByColor.size) {
			const fw = Math.max(1.6, w * 0.8);
			ctx.setLineDash([Math.max(4, w * 2.2), Math.max(3, w * 1.4)]);
			ctx.lineCap = "butt";
			for (const [key, path] of freeByColor) {
				const c = key[0] === "d" ? key.slice(1) : key;
				ctx.globalAlpha = key[0] === "d" ? 0.15 : 1;
				if (needsCasing(c)) {
					ctx.strokeStyle = T.casing;
					ctx.lineWidth = fw + 1.5;
					ctx.stroke(path);
				}
				ctx.strokeStyle = c;
				ctx.lineWidth = fw;
				ctx.stroke(path);
			}
			ctx.setLineDash([]);
			ctx.lineCap = "round";
			ctx.globalAlpha = 1;
		}

		// platform casings (drawn under the colours)
		const casing = new Path2D();
		let nCase = 0;
		for (const t of visible) {
			if (!t.platform || s < 0.25) continue;
			const n = Math.max(1, stripes(t).length);
			if (n === 1) trackPath(casing, t, 0);
			else for (let k = 0; k < n; k++) trackPath(casing, t, (k - (n - 1) / 2) * w);
			nCase++;
		}
		if (nCase) {
			ctx.globalAlpha = dimmed ? 0.35 : 1;
			ctx.strokeStyle = T.platform;
			ctx.lineWidth = w + Math.max(3, w * 0.8);
			ctx.lineCap = "butt";
			ctx.stroke(casing);
			ctx.lineCap = "round";
		}

		// lines, batched by colour
		const byColor = new Map();
		for (const t of visible) {
			const bands = stripes(t), n = bands.length;
			for (let k = 0; k < n; k++) {
				const key = (dimmed && !bands[k].lines.includes(highlight) ? "d" : "") + bands[k].color;
				if (!byColor.has(key)) byColor.set(key, new Path2D());
				trackPath(byColor.get(key), t, (k - (n - 1) / 2) * w);
			}
		}
		// a thin contrasting edge under colours that are hard to see on the background (yellows and greys in light mode, dark blues in dark mode)
		ctx.lineWidth = w + Math.max(1.2, Math.min(3, w * 0.35));
		for (const [key, path] of byColor) {
			const c = key[0] === "d" ? key.slice(1) : key;
			if (!needsCasing(c)) continue;
			ctx.globalAlpha = key[0] === "d" ? 0.12 : 1;
			ctx.strokeStyle = T.casing;
			ctx.stroke(path);
		}
		ctx.globalAlpha = 1;
		ctx.lineWidth = w;
		for (const [key, path] of byColor) {
			const dimPath = key[0] === "d";
			ctx.globalAlpha = dimPath ? 0.18 : 1;
			ctx.strokeStyle = dimPath ? key.slice(1) : key;
			ctx.stroke(path);
		}
		ctx.globalAlpha = 1;
		if (dimmed) { // draw the highlighted line again on top
			const path = new Path2D();
			for (const t of visible) {
				const bands = stripes(t);
				const k = bands.findIndex(b => b.lines.includes(highlight));
				if (k >= 0) trackPath(path, t, (k - (bands.length - 1) / 2) * w);
			}
			if (needsCasing(dim.lines[highlight].color)) {
				ctx.lineWidth = w + Math.max(1.2, Math.min(3, w * 0.35));
				ctx.strokeStyle = T.casing;
				ctx.stroke(path);
				ctx.lineWidth = w;
			}
			ctx.strokeStyle = dim.lines[highlight].color;
			ctx.stroke(path);
		}

		// direction of travel: small arrowheads along each track, pointing the way trains go (both ways on a two-way track)
		if (opts.arrows && s > 0.25) {
			const gap = Math.max(24, 170 / s); // blocks between arrows
			const size = Math.max(3.5, Math.min(7, w * 0.75));
			ctx.globalAlpha = dimmed ? 0.35 : 1;
			ctx.fillStyle = themeName === "dark" ? "#f8f9fa" : "#fff";
			ctx.strokeStyle = themeName === "dark" ? "#101418" : "#202122";
			ctx.lineWidth = 1.2;
			ctx.lineJoin = "miter";
			const ox = W / 2 - view.x * s, oz = H / 2 - view.z * s;
			const head = (x, y, ux, uy) => {
				ctx.beginPath();
				ctx.moveTo(x + ux * size, y + uy * size);
				ctx.lineTo(x - ux * size * 0.8 - uy * size * 0.8, y - uy * size * 0.8 + ux * size * 0.8);
				ctx.lineTo(x - ux * size * 0.35, y - uy * size * 0.35);
				ctx.lineTo(x - ux * size * 0.8 + uy * size * 0.8, y - uy * size * 0.8 - ux * size * 0.8);
				ctx.closePath();
				ctx.fill(); ctx.stroke();
			};
			for (const t of visible) {
				if (!t.dir || (t.siding && !opts.sidings) || (!t.lines.length && !t.free.length && !t.siding && !t.platform && !opts.unused)) continue;
				if (t.len * s < 26) continue;
				const p = t.pts, n = Math.max(1, Math.floor(t.len / gap)), first = (t.len - (n - 1) * gap) / 2;
				let seg = 0, acc = 0;
				for (let k = 0; k < n; k++) {
					const want = n === 1 ? t.len / 2 : first + k * gap;
					while (seg < p.length - 4 && acc + Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]) < want) { acc += Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]); seg += 2; }
					const L = Math.hypot(p[seg + 2] - p[seg], p[seg + 3] - p[seg + 1]) || 1, f = Math.min(1, Math.max(0, (want - acc) / L));
					const wx = p[seg] + (p[seg + 2] - p[seg]) * f, wz = p[seg + 1] + (p[seg + 3] - p[seg + 1]) * f;
					if (wx < vx0 || wx > vx1 || wz < vz0 || wz > vz1) continue;
					const ux = (p[seg + 2] - p[seg]) / L, uy = (p[seg + 3] - p[seg + 1]) / L, x = wx * s + ox, y = wz * s + oz;
					if (t.dir === 12) { head(x + ux * size * 1.1, y + uy * size * 1.1, ux, uy); head(x - ux * size * 1.1, y - uy * size * 1.1, -ux, -uy); }
					else if (t.dir === 4) head(x, y, ux, uy);
					else head(x, y, -ux, -uy);
				}
			}
			ctx.lineJoin = "round";
			ctx.globalAlpha = 1;
		}

		// hovered track
		if (hover && hover.pts) {
			const path = new Path2D();
			trackPath(path, hover, 0);
			ctx.strokeStyle = T.hoverTrack;
			ctx.lineWidth = Math.max(2, w * 0.45);
			ctx.stroke(path);
		}

		// platform numbers when close in: every platform, outlined in the colour of a line stopping there (grey for a free track)
		if (opts.platforms && s > 0.9) {
			ctx.font = `700 ${Math.min(13, 8 + s * 1.2)}px system-ui, sans-serif`;
			ctx.textAlign = "center"; ctx.textBaseline = "middle";
			for (const b of dim.platBadges) {
				if (b.x < vx0 || b.x > vx1 || b.z < vz0 || b.z > vz1) continue;
				const [px, py] = toScreen(b.x + 0.5, b.z + 0.5);
				const tw = ctx.measureText(b.label).width + 6, th = Math.min(16, 11 + s);
				ctx.fillStyle = T.bg; ctx.strokeStyle = b.color || (themeName === "dark" ? "#a2a9b1" : "#72777d"); ctx.lineWidth = 1.5;
				ctx.beginPath(); ctx.roundRect ? ctx.roundRect(px - tw / 2, py - th / 2, tw, th, 3) : ctx.rect(px - tw / 2, py - th / 2, tw, th); ctx.fill(); ctx.stroke();
				ctx.fillStyle = T.text || (themeName === "dark" ? "#eaecf0" : "#202122");
				ctx.fillText(b.label, px, py + 0.5);
			}
		}
		// fare zone names: once per zone, near the middle of its stations
		if (opts.zones && fz.dims.includes(dim.index) && s > 0.015) {
			ctx.font = `700 12px system-ui, sans-serif`;
			ctx.textAlign = "center"; ctx.textBaseline = "middle";
			const placed = [];
			fz.names.forEach((label, zi) => {
				const at = fz.labels && fz.labels[zi];
				if (!at || at[0] < vx0 || at[0] > vx1 || at[1] < vz0 || at[1] > vz1) return;
				const [px, py] = toScreen(at[0], at[1]), tw = ctx.measureText(label).width + 12;
				if (placed.some(([x, y, w]) => Math.abs(x - px) < (w + tw) / 2 + 4 && Math.abs(y - py) < 22)) return;
				placed.push([px, py, tw]);
				ctx.fillStyle = zoneColor(zi);
				ctx.beginPath(); ctx.roundRect ? ctx.roundRect(px - tw / 2, py - 9, tw, 18, 9) : ctx.rect(px - tw / 2, py - 9, tw, 18); ctx.fill();
				ctx.fillStyle = "#fff"; ctx.fillText(label, px, py + 0.5);
			});
		}

		for (const st of dim.stations) st.label = null;
		if (opts.labels) drawLabels(vx0, vz0, vx1, vz1);
	}

	function roundRect(x, y, w, h, r) {
		ctx.beginPath();
		ctx.moveTo(x + r, y);
		ctx.arcTo(x + w, y, x + w, y + h, r);
		ctx.arcTo(x + w, y + h, x, y + h, r);
		ctx.arcTo(x, y + h, x, y, r);
		ctx.arcTo(x, y, x + w, y, r);
		ctx.closePath();
	}

	function drawGrid(vx0, vz0, vx1, vz1) {
		const s = view.s;
		let step = 10;
		for (const c of [10, 50, 100, 500, 1000, 5000, 10000, 50000]) {
			step = c;
			if (c * s >= 90) break;
		}
		ctx.strokeStyle = T.grid;
		ctx.lineWidth = 1;
		ctx.beginPath();
		for (let x = Math.ceil(vx0 / step) * step; x <= vx1; x += step) {
			const [px] = toScreen(x, 0);
			ctx.moveTo(Math.round(px) + 0.5, 0);
			ctx.lineTo(Math.round(px) + 0.5, H);
		}
		for (let z = Math.ceil(vz0 / step) * step; z <= vz1; z += step) {
			const [, py] = toScreen(0, z);
			ctx.moveTo(0, Math.round(py) + 0.5);
			ctx.lineTo(W, Math.round(py) + 0.5);
		}
		ctx.stroke();
		ctx.fillStyle = T.gridText;
		ctx.font = "10px system-ui, sans-serif";
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		for (let x = Math.ceil(vx0 / step) * step; x <= vx1; x += step) ctx.fillText(String(x), toScreen(x, 0)[0] + 3, 4);
		ctx.textBaseline = "bottom";
		for (let z = Math.ceil(vz0 / step) * step; z <= vz1; z += step) ctx.fillText(String(z), 4, toScreen(0, z)[1] - 2);
	}

	function drawLabels(vx0, vz0, vx1, vz1) {
		const s = view.s;
		const placed = [];
		const minLines = s < 0.02 ? 4 : s < 0.04 ? 3 : s < 0.08 ? 2 : s < 0.15 ? 1 : 0;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		let count = 0;
		for (const st of dim.stations) {
			if (st.lines.length < minLines) continue;
			if (st.x1 < vx0 || st.x0 > vx1 || st.z1 < vz0 || st.z0 > vz1) continue;
			const [cx, cy] = toScreen(st.cx, st.cz);
			const big = st.lines.length >= 3;
			const fontFamily = `system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", "Yu Gothic", "Malgun Gothic", "PingFang SC", "Hiragino Sans", sans-serif`;
			const mainFont = `${big ? 600 : 500} ${big ? 13 : 12}px ${fontFamily}`;
			const otherFont = `400 11px ${fontFamily}`;
			const text = mainName(st.name) + (isAirport(st.name) ? " ✈" : "");
			const other = otherNames(st.name).join(" / ");
			ctx.font = mainFont;
			const tw = ctx.measureText(text).width;
			ctx.font = otherFont;
			const ow = other ? ctx.measureText(other).width : 0;
			const w = Math.max(tw, ow);
			const boxH = other ? 30 : 16;
			const halfH = Math.max(0, (st.z1 - st.z0) * s / 2);
			const dot = s <= 0.3; // a station dot when zoomed out, the name above it
			const bottom = dot ? cy - 4 : cy - halfH - 2; // the label sits just above the dot / station
			const box = [cx - w / 2 - 4, bottom - boxH, cx + w / 2 + 4, bottom];
			if (placed.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
			placed.push(box);
			if (dot) {
				ctx.fillStyle = T.dotFill;
				ctx.strokeStyle = T.dotStroke;
				ctx.lineWidth = 1.5;
				ctx.beginPath();
				ctx.arc(cx, cy, big ? 4 : 3, 0, Math.PI * 2);
				ctx.fill();
				ctx.stroke();
			}
			// English (main) name, with the other-language names in smaller type underneath
			const mainY = bottom - boxH + 8;
			ctx.font = mainFont;
			ctx.lineWidth = 3.5;
			ctx.strokeStyle = T.halo;
			ctx.strokeText(text, cx, mainY);
			ctx.fillStyle = T.text;
			ctx.fillText(text, cx, mainY);
			if (other) {
				ctx.font = otherFont;
				ctx.strokeText(other, cx, mainY + 14);
				ctx.fillStyle = T.textOther;
				ctx.fillText(other, cx, mainY + 14);
			}
			st.label = box;
			if (++count > 400) break;
		}
	}

	// ------------------------------------------------------------------ hit testing
	function pick(px, py) {
		if (!dim) return null;
		// station labels first
		for (const st of dim.stations) {
			const b = st.label;
			if (b && px >= b[0] && px <= b[2] && py >= b[1] && py <= b[3]) return st;
		}
		const [wx, wz] = toWorld(px, py);
		const r = 7 / view.s;
		let best = null, bestD = r;
		for (const id of near(dim.grid, dim.CELL, wx - r, wz - r, wx + r, wz + r)) {
			const t = dim.tracks[id];
			if (t.lines.length === 0 && t.free.length === 0 && ((t.siding && !opts.sidings) || (!t.siding && !t.platform && !opts.unused))) continue;
			const p = t.pts;
			for (let i = 2; i < p.length; i += 2) {
				const d = segDist(wx, wz, p[i - 2], p[i - 1], p[i], p[i + 1]);
				if (d < bestD) {
					bestD = d;
					best = t;
				}
			}
		}
		if (best) return best;
		if (view.s > 0.12) {
			for (const st of dim.stations) if (wx >= st.x0 && wx <= st.x1 && wz >= st.z0 && wz <= st.z1) return st;
		}
		return null;
	}
	function segDist(px, pz, x1, z1, x2, z2) {
		const dx = x2 - x1, dz = z2 - z1;
		const l = dx * dx + dz * dz;
		let t = l ? ((px - x1) * dx + (pz - z1) * dz) / l : 0;
		t = Math.max(0, Math.min(1, t));
		return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
	}

	function lineChip(L) {
		return `<span class="chip" style="background:${L.color}"></span>${esc(mainName(L.name))}`;
	}
	function showTip(obj, px, py) {
		if (!obj) {
			tip.hidden = true;
			return;
		}
		let html;
		if (obj.pts) {
			const kind = obj.platform ? "Platform track" : obj.siding ? "Siding" : "Track";
			const fixedLines = obj.freeInfo && obj.freeInfo.length ? obj.lines.filter(i => !obj.freeInfo.includes(i)) : obj.lines;
			const freeLines = obj.freeInfo || [];
			html = `<b>${kind}</b> <small>Y ${obj.y} · ${Math.round(obj.len)} blocks</small>` +
				(fixedLines.length ? `<div class="tip-lines">${fixedLines.map(i => `<div>${lineChip(dim.lines[i])}</div>`).join("")}</div>` : "") +
				(freeLines.length ? `<div class="tip-lines"><div class="muted">Free track, used by:</div>${freeLines.map(i => `<div>${lineChip(dim.lines[i])}</div>`).join("")}</div>` : "") +
				(obj.siding && obj.depot ? `<div class="muted">Yard: ${esc(obj.depot)}</div>` : "") +
				(obj.siding && obj.sidingLines.length ? `<div class="tip-lines"><div class="muted">Keeps trains for:</div>${obj.sidingLines.map(i => `<div>${lineChip(dim.lines[i])}</div>`).join("")}</div>` : "") +
				(obj.siding && !obj.sidingLines.length && obj.sidingNamed.length ? `<div class="tip-lines"><div class="muted">Named for (no trains assigned yet):</div>${obj.sidingNamed.map(i => `<div>${lineChip(dim.lines[i])}</div>`).join("")}</div>` : "") +
				(!obj.lines.length && !obj.free.length && !(obj.siding && (obj.sidingLines.length || obj.sidingNamed.length)) ? `<div class="muted">${obj.siding ? "No line keeps trains here" : "No line runs here"}</div>` : "");
		} else {
			const other = otherNames(obj.name);
			html = `<b>${esc(mainName(obj.name))}</b>${other.length ? `<div class="muted">${other.map(esc).join(" / ")}</div>` : ""}` +
				(obj.lines.length ? `<div class="tip-lines">${obj.lines.map(i => `<div>${lineChip(dim.lines[i])}</div>`).join("")}</div>` : "") +
				(links.has(`${dim.index}|${obj.name}`) ? `<div class="muted">${matchMedia("(hover: none)").matches ? "Tap again" : "Click"} to open the article</div>` : "");
		}
		tip.innerHTML = html;
		tip.hidden = false;
		const r = tip.getBoundingClientRect();
		tip.style.left = Math.max(8, Math.min(W - r.width - 8, px + 14)) + "px";
		tip.style.top = Math.max(8, Math.min(H - r.height - 8, py + 14)) + "px";
	}

	// ------------------------------------------------------------------ input
	const pointers = new Map();
	let dragged = false, pinch = null;
	canvas.addEventListener("pointerdown", e => {
		canvas.setPointerCapture(e.pointerId);
		pointers.set(e.pointerId, {x: e.offsetX, y: e.offsetY});
		dragged = false;
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()];
			pinch = {d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2};
		}
	});
	canvas.addEventListener("pointermove", e => {
		const prev = pointers.get(e.pointerId);
		if (!prev) {
			const obj = pick(e.offsetX, e.offsetY);
			if (obj !== hover) {
				hover = obj;
				draw();
			}
			canvas.style.cursor = obj && !obj.pts && links.has(`${dim.index}|${obj.name}`) ? "pointer" : "grab";
			showTip(obj, e.offsetX, e.offsetY);
			const [wx, wz] = toWorld(e.offsetX, e.offsetY);
			coords.textContent = `X ${Math.floor(wx)}, Z ${Math.floor(wz)}`;
			return;
		}
		const cur = {x: e.offsetX, y: e.offsetY};
		if (pointers.size === 2 && pinch) {
			pointers.set(e.pointerId, cur);
			const [a, b] = [...pointers.values()];
			const d = Math.hypot(a.x - b.x, a.y - b.y);
			const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
			const [wx, wz] = toWorld(pinch.mx, pinch.my);
			view.s = clampScale(pinch.s * d / Math.max(1, pinch.d));
			view.x = wx - (mx - W / 2) / view.s;
			view.z = wz - (my - H / 2) / view.s;
			pinch.mx = mx;
			pinch.my = my;
			pinch.s = view.s;
			pinch.d = d;
			dragged = true;
			draw();
			saveHash();
			return;
		}
		const dx = cur.x - prev.x, dy = cur.y - prev.y;
		if (Math.abs(dx) + Math.abs(dy) > 2) dragged = true;
		view.x -= dx / view.s;
		view.z -= dy / view.s;
		pointers.set(e.pointerId, cur);
		tip.hidden = true;
		canvas.style.cursor = "grabbing";
		draw();
		saveHash();
	});
	const up = e => {
		const was = pointers.has(e.pointerId);
		pointers.delete(e.pointerId);
		if (pointers.size < 2) pinch = null;
		canvas.style.cursor = "grab";
		if (was && !dragged && e.type === "pointerup") click(e.offsetX, e.offsetY, e.pointerType);
	};
	canvas.addEventListener("pointerup", up);
	canvas.addEventListener("pointercancel", up);
	canvas.addEventListener("pointerleave", () => {
		if (!pointers.size) {
			tip.hidden = true;
			if (hover) {
				hover = null;
				draw();
			}
		}
	});
	canvas.addEventListener("wheel", e => {
		e.preventDefault();
		zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0018)));
		saveHash();
	}, {passive: false});
	canvas.addEventListener("dblclick", e => {
		zoomAt(e.offsetX, e.offsetY, 2.5);
		saveHash();
	});

	function click(px, py, type) {
		const obj = pick(px, py);
		if (!obj) {
			if (highlight != null) setHighlight(null);
			tip.hidden = true;
			return;
		}
		if (!obj.pts) {
			const url = links.get(`${dim.index}|${obj.name}`);
			if (url && (type === "mouse" || !tip.hidden && hover === obj)) {
				location.href = url;
				return;
			}
		} else if (obj.lines.length || (obj.siding && (obj.sidingLines.length || obj.sidingNamed.length))) {
			const pool = obj.lines.length ? obj.lines : obj.sidingLines.length ? obj.sidingLines : obj.sidingNamed;
			const cur = pool.indexOf(highlight);
			setHighlight(cur < 0 ? pool[0] : cur + 1 < pool.length ? pool[cur + 1] : null);
		}
		hover = obj;
		showTip(obj, px, py);
		draw();
	}

	function setHighlight(i) {
		highlight = i;
		document.body.classList.toggle("has-highlight", i != null);
		const chip = $(".tm-highlight");
		if (chip) chip.remove();
		if (i != null) {
			const L = dim.lines[i];
			const div = document.createElement("div");
			div.className = "tm-highlight";
			const url = links.get(`${dim.index}|\u0001${L.name}`);
			div.innerHTML = `${lineChip(L)}${url ? ` <a href="${url}">article</a>` : ""} <button aria-label="Show all lines">×</button>`;
			div.querySelector("button").onclick = () => setHighlight(null);
			$(".tm-map").appendChild(div);
		}
		draw();
		saveHash();
	}

	applyTheme(themeName);
	document.querySelectorAll(".tm-controls button").forEach(b => b.addEventListener("click", () => {
		if (b.dataset.theme !== undefined) { applyTheme(themeName === "dark" ? "light" : "dark"); draw(); return; }
		if (b.dataset.fit !== undefined) fit(dim && dim.bbox);
		else zoomAt(W / 2, H / 2, b.dataset.zoom === "1" ? 2 : 0.5);
		saveHash();
	}));
	// hide or show the key along the bottom (remembered in this browser)
	const legend = document.querySelector(".tm-legend"), legendToggle = document.querySelector(".tm-legend-toggle");
	const setLegend = hidden => {
		if (!legend || !legendToggle) return;
		legend.classList.toggle("collapsed", hidden);
		legendToggle.textContent = hidden ? "Show key" : "Hide";
		legendToggle.setAttribute("aria-expanded", String(!hidden));
		try { localStorage.setItem("gf-tm-key", hidden ? "hidden" : "shown"); } catch (e) {}
	};
	try { if (localStorage.getItem("gf-tm-key") === "hidden") setLegend(true); } catch (e) {}
	if (legendToggle) legendToggle.addEventListener("click", () => setLegend(!legend.classList.contains("collapsed")));
	document.querySelectorAll(".tm-legend input").forEach(i => i.addEventListener("change", () => {
		opts[i.dataset.opt] = i.checked;
		draw();
	}));
	window.addEventListener("keydown", e => {
		if (e.target.tagName === "INPUT") return;
		if (e.key === "+" || e.key === "=") zoomAt(W / 2, H / 2, 1.6);
		else if (e.key === "-") zoomAt(W / 2, H / 2, 1 / 1.6);
		else if (e.key === "Escape") setHighlight(null);
		else return;
		saveHash();
	});
	window.addEventListener("resize", resize);

	// ------------------------------------------------------------------ search
	function searchItems(q) {
		q = q.trim().toLowerCase();
		if (!q || !dim) return [];
		const out = [];
		for (const L of dim.lines) if (L.tracks && L.name.toLowerCase().includes(q)) out.push({kind: "line", L, score: L.name.toLowerCase().startsWith(q) ? 0 : 1});
		for (const st of dim.stations) if (st.name.toLowerCase().includes(q)) out.push({kind: "station", st, score: mainName(st.name).toLowerCase().startsWith(q) ? 0 : 2});
		return out.sort((a, b) => a.score - b.score).slice(0, 12);
	}
	let items = [];
	searchInput.addEventListener("input", () => {
		items = searchItems(searchInput.value);
		suggest.innerHTML = items.map((it, i) => `<li><a href="#" data-i="${i}">${it.kind === "line" ? lineChip(it.L) : `<span class="dot"></span>${esc(mainName(it.st.name))}`}<small>${it.kind}</small></a></li>`).join("");
		suggest.classList.toggle("open", items.length > 0);
	});
	suggest.addEventListener("click", e => {
		const a = e.target.closest("a");
		if (!a) return;
		e.preventDefault();
		choose(items[+a.dataset.i]);
	});
	$(".tm-search").addEventListener("submit", e => {
		e.preventDefault();
		if (items[0]) choose(items[0]);
	});
	searchInput.addEventListener("blur", () => setTimeout(() => suggest.classList.remove("open"), 200));
	function choose(it) {
		suggest.classList.remove("open");
		searchInput.blur();
		if (it.kind === "line") {
			setHighlight(it.L.i);
			fit(it.L.bbox);
		} else {
			view.x = it.st.cx;
			view.z = it.st.cz;
			view.s = Math.max(view.s, 1.5);
			hover = it.st;
			draw();
			const [px, py] = toScreen(it.st.cx, it.st.cz);
			showTip(it.st, px, py);
		}
		saveHash();
	}

	// ------------------------------------------------------------------ start
	function useDim(i) {
		const d = data.dims.find(x => x.index === i) || data.dims[0];
		dim = decode(d);
		highlight = null;
		hover = null;
		document.body.classList.remove("has-highlight");
		const chip = $(".tm-highlight");
		if (chip) chip.remove();
	}

	function fromHash() {
		const m = location.hash.slice(1).split("/");
		if (m.length < 4) return false;
		const [di, x, z, s, line] = m;
		if (+di !== dim.index && data.dims.some(d => d.index === +di)) {
			useDim(+di);
			dimSelect.value = di;
		}
		view = {x: +x || 0, z: +z || 0, s: clampScale(+s || 1)};
		if (line) {
			let name = line;
			try { name = decodeURIComponent(line); } catch (e) { /* malformed hash */ }
			const L = dim.lines.find(l => l.name === name);
			if (L) setHighlight(L.i);
		}
		draw();
		return true;
	}

	function ago(ms) {
		const m = Math.round((Date.now() - ms) / 60000);
		if (m < 1) return "just now";
		if (m < 60) return `${m} min ago`;
		const h = Math.round(m / 60);
		if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
		return new Date(ms).toLocaleDateString(undefined, {year: "numeric", month: "short", day: "numeric"});
	}

	resize();
	fetch("/track-map.json", {cache: "no-cache"}).then(r => r.ok ? r.json() : r.json().then(j => Promise.reject(new Error(j.error || r.status)))).then(json => {
		data = json;
		data.dims = data.dims.filter(d => d.tracks && d.tracks.length);
		if (!data.dims.length) throw new Error("The world has no tracks yet.");
		if (data.dims.length > 1) {
			dimSelect.innerHTML = data.dims.map(d => `<option value="${d.index}">${esc(String(d.dimension).replace(/^minecraft[\/:]/, "").replace(/_/g, " "))}</option>`).join("");
			dimSelect.hidden = false;
			dimSelect.addEventListener("change", () => {
				useDim(+dimSelect.value);
				fit(dim.bbox);
				saveHash();
			});
		}
		useDim(data.dims[0].index);
		const when = $(".tm-updated");
		when.textContent = `Updated ${ago(data.generated)}`;
		when.title = `Uploaded by the game when the world was closed: ${new Date(data.generated).toLocaleString()}`;
		status.remove();
		if (!fromHash()) fit(dim.bbox);
		window.addEventListener("hashchange", fromHash);
	}).catch(e => {
		status.textContent = e.message === "Failed to fetch" ? "Couldn't load the track map." : e.message;
		status.classList.add("error");
	});
})();
