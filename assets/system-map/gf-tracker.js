// Greenfield live train tracker for the MTR Transport System Map.
// Trains are drawn as line bullets (circle in the line colour with the line number) that slide along the drawn lines.
(() => {
	"use strict";
	const POLL_MS = 1000;
	const HELD_MS = 4000; // stopped between stations this long counts as held up
	const LATE_MS = 60000; // this far behind the timetable counts as delayed
	const CONGESTED = "#ff1744";
	const RADIUS = 11;
	const STORE_KEY = "gf_tracker_visible";
	let visible = true;
	try {
		visible = localStorage.getItem(STORE_KEY) !== "false";
	} catch (e) {
	}

	// The Greenfield Wiki's copy of the map has no live game: it sets window.gfTrackerOptions =
	// {source: () => vehicles, visible: () => bool, button: false} and works the trains out from the timetable.
	const options = window.gfTrackerOptions || {};
	const isVisible = () => options.visible ? !!options.visible() : visible;

	const trains = new Map(); // id -> state
	let hovered = null;
	let pinned = null;
	let lastFetch = 0;
	let fetching = false;
	let overlay, ctx, tooltip, button;
	let stationCache = {list: null, byId: new Map()};
	// stations with a lift (step-free access): a wheelchair badge right after the station's name, whether or not trains are shown
	const ACCESSIBLE_MS = 60000;
	const BADGE_CLASS = "gf-accessible";
	const BADGE_TITLE = "Step-free access: this station has a lift";
	// airport stations: a plane badge right after the name (worked out from the station's name)
	const AIRPORT_CLASS = "gf-airport";
	const AIRPORT_TITLE = "Airport station";
	const isAirport = name => {
		const all = String(name || "").split("|").map(s => s.trim()).filter(Boolean);
		return all.some(n => /\bairport\b|空港|공항|机场|機場|аэропорт/i.test(n) && !/fuel farm|cargo/i.test(n) || /^[A-Z]{2,4} Terminal \d+$/.test(n));
	};
	let accessible = new Set();
	let accessibleAt = 0;
	let badgedAt = 0;

	const map = () => window.gfMap;

	const cleanName = (name, full) => {
		const parts = String(name || "").split("|").map(s => s.trim()).filter(Boolean);
		return full ? parts.join(" / ") : (parts[0] || "");
	};

	const colorHex = c => "#" + ((Number(c) >>> 0) & 0xFFFFFF).toString(16).padStart(6, "0");

	const textColor = c => {
		const n = (Number(c) >>> 0) & 0xFFFFFF;
		const r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
		return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? "#111" : "#fff";
	};

	const bulletText = t => {
		const number = cleanName(t.number);
		if (number) {
			return number.length > 3 ? number.substring(0, 3) : number;
		}
		const name = cleanName(t.name).replace(/\bline\b/i, "").trim();
		if (!name) {
			return "";
		}
		const words = name.split(/\s+/).filter(Boolean);
		return words.length > 1 && /^[A-Za-z]/.test(words[1]) && words.length <= 3 ? (words[0][0] + words[1][0]).toUpperCase() : name[0].toUpperCase();
	};

	const stations = () => {
		const list = map()?.mapDataService?.stations;
		if (list && list !== stationCache.list || (list && list.length !== stationCache.byId.size)) {
			stationCache = {list, byId: new Map(list.map(s => [s.id, s]))};
		}
		return stationCache.byId;
	};

	// ---------------------------------------------------------------- data
	const loadAccessible = () => {
		const m = map();
		const now = Date.now();
		if (!m || now - accessibleAt < ACCESSIBLE_MS) {
			return;
		}
		accessibleAt = now;
		let request;
		if (options.accessible) {
			request = Promise.resolve().then(() => options.accessible());
		} else {
			let url;
			try {
				url = m.clientsService.getUrl("gf-accessible");
			} catch (e) {
				url = `${document.location.origin}${document.location.pathname}mtr/api/map/gf-accessible?dimension=0`;
			}
			request = fetch(url).then(r => r.json()).then(json => (json && json.data ? json.data : json || {}).accessible);
		}
		request.then(list => Array.isArray(list) && (accessible = new Set(list))).catch(() => {
		});
	};

	// the International Symbol of Access: white wheelchair user on a blue square
	const BADGE_SVG = `<svg viewBox="0 0 20 20" width="100%" height="100%" aria-hidden="true">` +
		`<rect x="0.75" y="0.75" width="18.5" height="18.5" rx="3.5" fill="#1565c0" stroke="#fff" stroke-width="1.5"/>` +
		`<g fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
		`<path d="M8.2 7.1V11H12.6L14.4 15.2"/><path d="M8.2 8.6H11.6"/><path d="M12.6 13.6A4.2 4.2 0 1 1 6.1 9.3"/></g>` +
		`<circle cx="8.8" cy="4.4" r="1.6" fill="#fff"/></svg>`;

	// the airport pictogram: white plane on a dark square
	const AIRPORT_SVG = `<svg viewBox="0 0 20 20" width="100%" height="100%" aria-hidden="true">` +
		`<rect x="0.75" y="0.75" width="18.5" height="18.5" rx="3.5" fill="#263238" stroke="#fff" stroke-width="1.5"/>` +
		`<path fill="#fff" d="M10 2.6c.75 0 1.15.75 1.15 1.7v3.9l5.2 3.1v1.6l-5.2-1.6v3.3l1.6 1.2v1.3L10 16.3l-2.75.8v-1.3l1.6-1.2v-3.3l-5.2 1.6v-1.6l5.2-3.1V4.3c0-.95.4-1.7 1.15-1.7z"/></svg>`;

	const makeBadge = (id, cls = BADGE_CLASS, title = BADGE_TITLE, svg = BADGE_SVG) => {
		const badge = document.createElement("span");
		badge.className = cls;
		badge.dataset.station = id;
		badge.title = title;
		badge.setAttribute("role", "img");
		badge.setAttribute("aria-label", title);
		badge.style.cssText = "display:inline-block;width:1.3em;height:1.3em;margin-left:.3em;vertical-align:-.3em;pointer-events:auto;cursor:help";
		badge.innerHTML = svg;
		return badge;
	};

	// The map's station labels are HTML, each placed right on its station: find the station under each label and
	// give the accessible ones a badge after their (first) name. Labels get reused as the map moves, so this re-checks.
	const updateBadges = (m, cam, rect, w2, h2) => {
		const labels = document.querySelectorAll(".label");
		const list = m.mapDataService?.stations || [];
		labels.forEach(label => {
			const name = label.querySelector(".station-name.text");
			if (!name) {
				return;
			}
			let want = null, plane = null;
			{
				const box = label.getBoundingClientRect();
				const marker = (label.firstElementChild || label).getBoundingClientRect();
				const cx = box.left + box.width / 2, cy = marker.top + marker.height / 2;
				let best = null, bestDistance = 3;
				list.forEach(station => {
					const d = Math.hypot((station.x - cam.position.x) * cam.zoom + w2 + rect.left - cx, (station.z + cam.position.y) * cam.zoom + h2 + rect.top - cy);
					if (d < bestDistance) {
						bestDistance = d;
						best = station;
					}
				});
				want = best && accessible.has(best.id) ? best.id : null;
				plane = best && isAirport(best.name) ? best.id : null;
			}
			label.querySelectorAll("." + BADGE_CLASS + ",." + AIRPORT_CLASS).forEach(badge => {
				const wanted = badge.classList.contains(AIRPORT_CLASS) ? plane : want;
				if (badge.parentElement !== name || badge.dataset.station !== wanted) {
					badge.remove();
				}
			});
			// plane first, then the wheelchair
			if (plane && !name.querySelector("." + AIRPORT_CLASS)) {
				name.insertBefore(makeBadge(plane, AIRPORT_CLASS, AIRPORT_TITLE, AIRPORT_SVG), name.querySelector("." + BADGE_CLASS));
			}
			if (want && !name.querySelector("." + BADGE_CLASS)) {
				name.appendChild(makeBadge(want));
			}
		});
	};

	const poll = () => {
		const m = map();
		if (!m || fetching || !isVisible()) {
			return;
		}
		const now = Date.now();
		if (now - lastFetch < POLL_MS) {
			return;
		}
		lastFetch = now;
		if (options.source) {
			Promise.resolve().then(() => options.source()).then(list => receive({vehicles: list || []})).catch(() => {
			});
			return;
		}
		fetching = true;
		let url;
		try {
			url = m.clientsService.getUrl("gf-vehicles");
		} catch (e) {
			url = `${document.location.origin}${document.location.pathname}mtr/api/map/gf-vehicles?dimension=0`;
		}
		fetch(url).then(r => r.json()).then(json => receive(json && json.data ? json.data : (json || {}))).catch(() => {
		}).finally(() => fetching = false);
	};

	const receive = data => {
		{
			const received = Date.now();
			const seen = new Set();
			(data.vehicles || []).forEach(v => {
				seen.add(v.id);
				const old = trains.get(v.id);
				const legKey = `${v.station1}>${v.station2}`;
				// (compare with the leg it was on before Object.assign below overwrites it: otherwise a train that moves on to
				// its next stretch kept its old progress there and slid back from near the far end)
				const oldLeg = old ? old.legKey : null;
				const t = old || {display: null};
				// paused: the game is paused or its window isn't focused, so the trains are standing still
				Object.assign(t, v, {received, legKey, sameLeg: oldLeg === legKey, paused: !!data.paused});
				if (oldLeg !== legKey) {
					t.displayFraction = v.fraction;
				}
				trains.set(v.id, t);
				// stopped between stations (a red signal or the train in front)
				t.stoppedSince = !v.atStation && !(v.speed > 1e-6) && v.station2 ? (old && old.stoppedSince || received) : null;
				const late = Number(v.deviation) || 0;
				t.congestion = t.stoppedSince && received - t.stoppedSince >= HELD_MS ? "Held between stations" :
					late >= LATE_MS ? `Running ${Math.round(late / 60000)} min late` : null;
			});
			[...trains.keys()].forEach(id => seen.has(id) || trains.delete(id));
			// simulated trains keep to the timetable and never stop between stations, so they are never shown as held up
		}
	};


	// ---------------------------------------------------------------- express running
	// A train runs express on a stretch where it passes stations that the line it shares the corridor with stops at:
	// "X Express" and the X line, and these corridors. Such trains are drawn as a diamond.
	const EXPRESS_CORRIDORS = [["Pink", "Purple"], ["Yellow", "Purple"], ["Blue", "Orange"], ["Azure", "Gray"], ["Helium (HE)", "Hydrogen (HY)"],
		["Lithium (LI)", "Hydrogen (HY)"], ["Hydrogen (HY)", "Phi (Φ)"], ["M1", "Teal"]];
	// stretches where a line runs express the whole way: [line, local line, from station, to station]
	const EXPRESS_SECTIONS = [["Hydrogen (HY)", "Phi (Φ)", "Sayama-Minami", "Boston South Station"],
		["Blue", "Orange", "Tranton Union Terminal", "Kalvin Hills"]];
	let expressCache = {routes: null, legs: new Map()};
	const baseName = name => String(name || "").split("|")[0].trim();
	const expressLegs = () => {
		const m = map();
		const routes = m?.mapDataService?.routes;
		if (!routes || routes === expressCache.routes) {
			return expressCache.legs;
		}
		const legs = new Map();
		try {
			const pos = new Map((m.mapDataService.stations || []).map(st => [st.id, st]));
			const byLine = new Map();
			routes.forEach(r => {
				const stops = [];
				(r.routePlatforms || []).forEach(p => {
					const id = p.station && p.station.id;
					if (id && stops[stops.length - 1] !== id) stops.push(id);
				});
				const name = baseName(r.name);
				if (!byLine.has(name)) byLine.set(name, []);
				byLine.get(name).push(stops);
			});
			const pairs = [];
			byLine.forEach((_, name) => {
				const base = /^(.*?)\s+Express$/i.exec(name);
				if (base && byLine.has(base[1])) pairs.push([name, base[1], true]);
			});
			EXPRESS_CORRIDORS.forEach(([a, b]) => {
				if (byLine.has(a) && byLine.has(b)) pairs.push([a, b, false], [b, a, false]);
			});
			const dist = (a, b) => {
				const p = pos.get(a), q = pos.get(b);
				return p && q ? Math.hypot(p.x - q.x, p.z - q.z) : 0;
			};
			// stated sections first: every leg inside them is express, and counts the local stops skipped
			// between the two stations both lines serve that the leg lies between
			const stationName = id => baseName(pos.get(id)?.name);
			EXPRESS_SECTIONS.forEach(([line, partner, from, to]) => {
				if (!byLine.has(line) || !byLine.has(partner)) return;
				const served = new Set(byLine.get(line).flat());
				const local = byLine.get(partner).reduce((a, b) => (b.length > a.length ? b : a), []);
				byLine.get(line).forEach(stops => {
					const iFrom = stops.findIndex(id => stationName(id) === from), iTo = stops.findIndex(id => stationName(id) === to);
					if (iFrom < 0 || iTo < 0) return;
					const span = new Set(stops.slice(Math.min(iFrom, iTo), Math.max(iFrom, iTo) + 1));
					const shared = stops.filter(id => span.has(id) && local.includes(id));
					const skippedBetween = (a, b) => {
						const ia = local.indexOf(a), ib = local.indexOf(b);
						return (ia < ib ? local.slice(ia + 1, ib) : local.slice(ib + 1, ia)).filter(id => !served.has(id)).length;
					};
					for (let i = 0; i + 1 < stops.length; i++) {
						const a = stops[i], b = stops[i + 1];
						if (!span.has(a) || !span.has(b)) continue;
						// the shared stops either side of this leg
						let lo = i, hi = i + 1;
						while (lo > 0 && !shared.includes(stops[lo]) && span.has(stops[lo - 1])) lo--;
						while (hi + 1 < stops.length && !shared.includes(stops[hi]) && span.has(stops[hi + 1])) hi++;
						const info = {skipped: shared.includes(stops[lo]) && shared.includes(stops[hi]) ? skippedBetween(stops[lo], stops[hi]) : 0, partner};
						legs.set(`${line}|${a}>${b}`, info);
						legs.set(`${line}|${b}>${a}`, info);
					}
				});
			});
			pairs.forEach(([line, partner, own]) => {
				const served = new Set(byLine.get(line).flat());
				byLine.get(line).forEach(stops => {
					for (let i = 0; i + 1 < stops.length; i++) {
						const a = stops[i], b = stops[i + 1];
						for (const other of byLine.get(partner)) {
							const ia = other.indexOf(a), ib = other.indexOf(b);
							if (ia < 0 || ib < 0 || Math.abs(ia - ib) < 2 || (!own && Math.abs(ia - ib) > 13)) continue;
							const between = ia < ib ? other.slice(ia + 1, ib) : other.slice(ib + 1, ia);
							if (between.some(id => served.has(id))) continue;
							if (!own) {
								const pts = ia < ib ? other.slice(ia, ib + 1) : other.slice(ib, ia + 1);
								let along = 0;
								for (let k = 1; k < pts.length; k++) along += dist(pts[k - 1], pts[k]);
								if (along > 1.6 * dist(a, b)) continue;
							}
							if (legs.has(`${line}|${a}>${b}`)) break;
							const info = {skipped: between.length, partner};
							legs.set(`${line}|${a}>${b}`, info);
							legs.set(`${line}|${b}>${a}`, info);
							break;
						}
					}
				});
			});
		} catch (e) {
		}
		expressCache = {routes, legs};
		return legs;
	};
	window.__gfExpressLegs = () => expressLegs();
	const expressInfo = t => !t.atStation && t.station2 ? expressLegs().get(`${baseName(t.name)}|${t.station1}>${t.station2}`) || null : null;

	// ---------------------------------------------------------------- geometry
	const polylineFor = (t) => {
		const m = map();
		const s1 = t.station1, s2 = t.station2;
		if (!s1 || !s2 || s1 === s2) {
			return null;
		}
		const key = s1 < s2 ? `${s1}_${s2}_${t.color}` : `${s2}_${s1}_${t.color}`;
		const points = m.pointsForLineConnection?.[key];
		const byId = stations();
		const a = byId.get(s1), b = byId.get(s2);
		let pts;
		if (points && points.length >= 2) {
			pts = points.map(p => [p[0], p[1]]);
			if (a) {
				const d0 = Math.hypot(pts[0][0] - a.x, pts[0][1] - a.z);
				const d1 = Math.hypot(pts[pts.length - 1][0] - a.x, pts[pts.length - 1][1] - a.z);
				if (d1 < d0) {
					pts.reverse();
				}
			}
		} else if (a && b) {
			pts = [[a.x, a.z], [b.x, b.z]];
		} else {
			return null;
		}
		return pts;
	};

	const pointAlong = (pts, f) => {
		let total = 0;
		const lengths = [];
		for (let i = 1; i < pts.length; i++) {
			const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
			lengths.push(l);
			total += l;
		}
		if (total <= 0) {
			return {x: pts[0][0], z: pts[0][1], angle: 0};
		}
		let target = Math.max(0, Math.min(1, f)) * total;
		for (let i = 0; i < lengths.length; i++) {
			if (target <= lengths[i] || i === lengths.length - 1) {
				const k = lengths[i] > 0 ? Math.min(1, target / lengths[i]) : 0;
				const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
				return {x: x1 + (x2 - x1) * k, z: z1 + (z2 - z1) * k, angle: Math.atan2(z2 - z1, x2 - x1)};
			}
			target -= lengths[i];
		}
		return {x: pts[pts.length - 1][0], z: pts[pts.length - 1][1], angle: 0};
	};

	const worldPosition = (t, now, dt) => {
		let target = t.fraction;
		if (!t.paused && !t.atStation && t.speed > 0 && t.length > 0) {
			target = Math.min(0.995, t.fraction + t.speed * (now - t.received) / t.length);
		}
		if (t.displayFraction == null) {
			t.displayFraction = target;
		}
		// ease towards the predicted position so corrections from the server never jump; on the same stretch a train
		// only ever moves forward, so if the prediction ran ahead (the game was paused, or a train was held) it waits
		// where it is until the real position catches up, instead of sliding back
		if (!(t.sameLeg && target < t.displayFraction)) {
			t.displayFraction += (target - t.displayFraction) * Math.min(1, dt / 250);
		}
		const pts = polylineFor(t);
		let p = null;
		if (pts) {
			p = pointAlong(pts, t.displayFraction);
			// point the bullet along the line a little way ahead, not along whatever short piece of line it's on
			// (the drawn lines have small jogs next to stations that point every which way)
			let total = 0;
			for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
			const look = total > 0 ? Math.min(0.35, 40 / total) : 0;
			const ahead = pointAlong(pts, Math.min(1, t.displayFraction + look));
			const behind = pointAlong(pts, Math.max(0, t.displayFraction - look));
			const dx = ahead.x - behind.x, dz = ahead.z - behind.z;
			if (Math.hypot(dx, dz) > 1e-6) p.angle = Math.atan2(dz, dx);
		} else {
			// no stretch to slide along (waiting at its first or last stop): show it at that station. Only if neither
			// station is known use the train's own position (MTR can report a finished train at 0, 0)
			const byId = stations();
			const at = byId.get(t.station1) || byId.get(t.station2);
			if (at) {
				p = {x: at.x, z: at.z, angle: null};
			} else if (t.x != null && !(Math.abs(t.x - 0.5) < 1e-6 && Math.abs(t.z - 0.5) < 1e-6)) {
				p = {x: t.x, z: t.z, angle: null};
			}
		}
		if (!p) {
			return null;
		}
		// stopped at a station: keep facing the way it came in
		if (t.atStation) {
			if (t.moveAngle != null) p.angle = t.moveAngle;
		} else if (p.angle != null) {
			t.moveAngle = p.angle;
		}
		return p;
	};

	// ---------------------------------------------------------------- drawing
	const setup = () => {
		overlay = document.createElement("canvas");
		overlay.id = "gf-train-overlay";
		overlay.style.cssText = "position:fixed;pointer-events:none;z-index:5;left:0;top:0";
		document.body.appendChild(overlay);
		ctx = overlay.getContext("2d");

		tooltip = document.createElement("div");
		tooltip.id = "gf-train-tooltip";
		tooltip.style.cssText = "position:fixed;z-index:1000;display:none;pointer-events:none;background:rgba(20,22,28,.92);color:#fff;" +
			"font:12px 'Noto Sans',sans-serif;padding:8px 10px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.35);max-width:280px;line-height:1.45";
		document.body.appendChild(tooltip);

		if (options.button === false) {
			button = null;
		} else {
		button = document.createElement("button");
		button.id = "gf-train-toggle";
		button.title = "Show or hide live trains";
		button.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:1000;border:none;border-radius:18px;padding:7px 12px;" +
			"font:600 12px 'Noto Sans',sans-serif;cursor:pointer;box-shadow:0 1px 6px rgba(0,0,0,.3)";
		const paintButton = () => {
			button.textContent = visible ? "🚆 Live trains: on" : "🚆 Live trains: off";
			button.style.background = visible ? "#1e88e5" : "#9e9e9e";
			button.style.color = "#fff";
		};
		paintButton();
		button.addEventListener("click", () => {
			visible = !visible;
			try {
				localStorage.setItem(STORE_KEY, String(visible));
			} catch (e) {
			}
			pinned = null;
			paintButton();
		});
		document.body.appendChild(button);
		}

		window.addEventListener("mousemove", e => {
			hovered = hit(e.clientX, e.clientY);
			if (!pinned) {
				showTooltip(hovered, e.clientX, e.clientY);
			}
		});
		window.addEventListener("click", e => {
			if (button && e.target === button) {
				return;
			}
			const t = hit(e.clientX, e.clientY);
			pinned = t ? {id: t.id} : null;
			showTooltip(t, e.clientX, e.clientY);
		}, true);
	};

	const hit = (cx, cy) => {
		if (!isVisible()) {
			return null;
		}
		let best = null, bestDistance = RADIUS + 4;
		trains.forEach(t => {
			if (t.screen) {
				const d = Math.hypot(t.screen.x - cx, t.screen.y - cy);
				if (d < bestDistance) {
					bestDistance = d;
					best = t;
				}
			}
		});
		return best;
	};

	const showTooltip = (t, cx, cy) => {
		if (!t) {
			tooltip.style.display = "none";
			return;
		}
		const kmh = Math.round(t.speed * 3600);
		const line = cleanName(t.name, true) || "Unnamed line";
		const dest = t.circular && t.circular !== "NONE" ? (t.circular === "CLOCKWISE" ? "Clockwise" : "Anticlockwise") : cleanName(t.destination, true);
		const s1 = cleanName(t.station1Name, true), s2 = cleanName(t.station2Name, true);
		let where;
		if (t.atStation) {
			where = `At <b>${esc(s1)}</b>${t.terminating ? " (terminating)" : ""}`;
		} else if (s2) {
			where = `Next stop <b>${esc(s2)}</b>${s1 ? `<br><span style="opacity:.75">from ${esc(s1)}</span>` : ""}`;
		} else {
			where = s1 ? `Leaving <b>${esc(s1)}</b>` : "";
		}
		tooltip.innerHTML =
			`<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">` +
			`<span style="display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;border-radius:11px;background:${colorHex(t.color)};color:${textColor(t.color)};font-weight:700;font-size:11px;border:2px solid #fff">${esc(bulletText(t))}</span>` +
			`<b>${esc(line)}</b></div>` +
			(dest ? `<div>to <b>${esc(dest)}</b></div>` : "") +
			(where ? `<div>${where}</div>` : "") +
			(expressInfo(t) ? `<div style="color:#ffd54f;font-weight:600">${expressInfo(t).skipped ? `◆ Express: skipping ${expressInfo(t).skipped} station${expressInfo(t).skipped === 1 ? "" : "s"} the ${esc(expressInfo(t).partner)} line stops at` : `◆ Express section`}</div>` : "") +
			(t.congestion ? `<div style="color:#ff8a80;font-weight:600">⚠ ${esc(t.congestion)}</div>` : "") +
			`<div style="opacity:.75">${t.paused ? "Paused (game not focused)" : t.atStation ? "Stopped" : kmh + " km/h"} · ${t.cars} car${t.cars === 1 ? "" : "s"}</div>`;
		tooltip.style.display = "block";
		const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
		tooltip.style.left = Math.min(window.innerWidth - w - 8, cx + 14) + "px";
		tooltip.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, cy - h - 12)) + "px";
	};

	const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);

	let lastFrame = Date.now();
	const frame = () => {
		requestAnimationFrame(frame);
		const m = map();
		if (!m || !m.camera) {
			return;
		}
		if (!overlay) {
			setup();
		}
		poll();
		loadAccessible();
		const now = Date.now();
		const dt = Math.min(500, now - lastFrame);
		lastFrame = now;

		let canvas;
		try {
			canvas = m.canvas();
		} catch (e) {
			return;
		}
		const rect = canvas.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		if (overlay.width !== Math.round(rect.width * dpr) || overlay.height !== Math.round(rect.height * dpr)) {
			overlay.width = Math.round(rect.width * dpr);
			overlay.height = Math.round(rect.height * dpr);
			overlay.style.width = rect.width + "px";
			overlay.style.height = rect.height + "px";
		}
		overlay.style.left = rect.left + "px";
		overlay.style.top = rect.top + "px";
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, rect.width, rect.height);
		const cam = m.camera;
		const w2 = canvas.clientWidth / 2, h2 = canvas.clientHeight / 2;

		// plane and wheelchair badges after the names of airport and accessible stations
		if (now - badgedAt > 150) {
			badgedAt = now;
			updateBadges(m, cam, rect, w2, h2);
		}

		if (!isVisible()) {
			trains.forEach(t => t.screen = null);
			return;
		}
		const list = [];
		// trains of a kind of line the map is hiding (its route-type buttons) are hidden too
		const visibility = m.mapDataService?.routeTypeVisibility || {};
		const routeTypes = new Map((m.mapDataService?.routes || []).map(r => [`${r.name}|${r.color}`, r.type]));
		trains.forEach(t => {
			const type = t.type || routeTypes.get(`${t.name}|${t.color}`);
			if (type && visibility[type] === "HIDDEN") {
				t.screen = null;
				return;
			}
			const p = worldPosition(t, now, dt);
			if (!p) {
				t.screen = null;
				return;
			}
			const sx = (p.x - cam.position.x) * cam.zoom + w2;
			const sy = (p.z + cam.position.y) * cam.zoom + h2;
			if (sx < -30 || sy < -30 || sx > rect.width + 30 || sy > rect.height + 30) {
				t.screen = null;
				return;
			}
			t.screen = {x: sx + rect.left, y: sy + rect.top};
			list.push({t, sx, sy, angle: p.angle});
		});

		const pulse = (Math.sin(now / 300) + 1) / 2;
		const focusId = pinned?.id || hovered?.id;
		list.sort((a, b) => (a.t.id === focusId) - (b.t.id === focusId));
		list.forEach(({t, sx, sy, angle}) => {
			const fill = colorHex(t.color);
			const r = t.id === focusId ? RADIUS + 2 : RADIUS;
			ctx.save();
			ctx.translate(sx, sy);
			// dwelling: soft pulsing ring
			if (t.atStation) {
				ctx.save();
				ctx.beginPath();
				ctx.arc(0, 0, r + 3 + pulse * 4, 0, Math.PI * 2);
				ctx.strokeStyle = fill;
				ctx.globalAlpha = 0.55 * (1 - pulse) + 0.15;
				ctx.lineWidth = 2;
				ctx.stroke();
				ctx.restore();
			}
			// the bullet: a circle that runs out into a point towards where the train is heading;
			// a train running express is a diamond (with the same point)
			ctx.beginPath();
			if (expressInfo(t)) {
				const d = r + 3;
				ctx.moveTo(0, -d);
				ctx.lineTo(d, 0);
				ctx.lineTo(0, d);
				ctx.lineTo(-d, 0);
				ctx.closePath();
			} else if (angle != null) {
				const a = 0.95; // half-angle where the point leaves the circle
				ctx.moveTo(Math.cos(angle) * (r + 8), Math.sin(angle) * (r + 8));
				ctx.lineTo(Math.cos(angle + a) * r, Math.sin(angle + a) * r);
				ctx.arc(0, 0, r, angle + a, angle - a + Math.PI * 2, false);
				ctx.closePath();
			} else {
				ctx.arc(0, 0, r, 0, Math.PI * 2);
			}
			ctx.shadowColor = "rgba(0,0,0,.35)";
			ctx.shadowBlur = 4;
			ctx.fillStyle = fill;
			ctx.fill();
			ctx.shadowBlur = 0;
			ctx.lineWidth = 2;
			ctx.strokeStyle = "#fff";
			ctx.lineJoin = "round";
			ctx.stroke();
			// express diamond: a small arrowhead just outside it, the way it's heading
			if (expressInfo(t) && angle != null) {
				const d = r + 3, tip = d + 9, base = d + 1;
				ctx.beginPath();
				ctx.moveTo(Math.cos(angle) * tip, Math.sin(angle) * tip);
				ctx.lineTo(Math.cos(angle) * base + Math.cos(angle + Math.PI / 2) * 5, Math.sin(angle) * base + Math.sin(angle + Math.PI / 2) * 5);
				ctx.lineTo(Math.cos(angle) * base - Math.cos(angle + Math.PI / 2) * 5, Math.sin(angle) * base - Math.sin(angle + Math.PI / 2) * 5);
				ctx.closePath();
				ctx.fillStyle = fill;
				ctx.fill();
				ctx.lineWidth = 1.5;
				ctx.strokeStyle = "#fff";
				ctx.stroke();
			}
			const label = bulletText(t);
			if (label) {
				// congested: the letters blink red
				ctx.fillStyle = t.congestion && Math.floor(now / 500) % 2 === 0 ? CONGESTED : textColor(t.color);
				ctx.font = `700 ${label.length > 2 ? 8 : label.length > 1 ? 10 : 12}px 'Noto Sans', Arial, sans-serif`;
				ctx.textAlign = "center";
				ctx.textBaseline = "middle";
				ctx.fillText(label, 0, 0.5);
			}
			ctx.restore();
		});

		if (pinned) {
			const t = trains.get(pinned.id);
			if (t && t.screen) {
				showTooltip(t, t.screen.x, t.screen.y);
			} else {
				pinned = null;
				tooltip.style.display = "none";
			}
		}
	};
	requestAnimationFrame(frame);
	setTimeout(() => {
		if (!map()) {
			const note = document.createElement("div");
			note.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:1000;background:#c62828;color:#fff;padding:7px 12px;border-radius:18px;font:600 12px 'Noto Sans',sans-serif";
			note.textContent = "Live trains need a hard refresh (Ctrl+F5)";
			document.body.appendChild(note);
			const check = setInterval(() => map() && (note.remove(), clearInterval(check)), 1000);
		}
	}, 8000);
})();
