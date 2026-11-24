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
	// stations with a lift (step-free access): a wheelchair badge beside the station, whether or not trains are shown
	const ACCESSIBLE_MS = 60000;
	const BADGE = 15;
	let accessible = new Set();
	let accessibleAt = 0;
	let badges = []; // {station, x, y} on screen, for hovering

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
	const drawAccessible = (x, y, size, focused) => {
		const u = size / 2;
		ctx.save();
		ctx.translate(x, y);
		ctx.shadowColor = "rgba(0,0,0,.35)";
		ctx.shadowBlur = focused ? 5 : 3;
		ctx.fillStyle = "#1565c0";
		ctx.beginPath();
		if (ctx.roundRect) {
			ctx.roundRect(-u, -u, size, size, size * 0.2);
		} else {
			ctx.rect(-u, -u, size, size);
		}
		ctx.fill();
		ctx.shadowBlur = 0;
		ctx.lineWidth = Math.max(1, size * 0.08);
		ctx.strokeStyle = "#fff";
		ctx.stroke();
		ctx.fillStyle = "#fff";
		ctx.strokeStyle = "#fff";
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		ctx.lineWidth = Math.max(1.2, size * 0.11);
		// head
		ctx.beginPath();
		ctx.arc(-0.12 * u, -0.6 * u, 0.15 * u, 0, Math.PI * 2);
		ctx.fill();
		// back and seat, then the leg down to the footrest
		ctx.beginPath();
		ctx.moveTo(-0.18 * u, -0.32 * u);
		ctx.lineTo(-0.18 * u, 0.1 * u);
		ctx.lineTo(0.28 * u, 0.1 * u);
		ctx.lineTo(0.46 * u, 0.52 * u);
		ctx.stroke();
		// arm
		ctx.beginPath();
		ctx.moveTo(-0.18 * u, -0.14 * u);
		ctx.lineTo(0.16 * u, -0.14 * u);
		ctx.stroke();
		// wheel, open at the top right where the seat meets it
		ctx.beginPath();
		ctx.arc(-0.12 * u, 0.3 * u, 0.42 * u, -0.25 * Math.PI, 1.38 * Math.PI, false);
		ctx.stroke();
		ctx.restore();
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
				const t = old || {display: null};
				Object.assign(t, v, {received, legKey, sameLeg: old && old.legKey === legKey});
				if (!old || old.legKey !== legKey) {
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
			// simulated trains keep to the timetable, so the only congestion is trains queueing: more than one train on
			// the same stretch between two stations at once - all but the front one are held up
			if (options.source) {
				const legs = new Map();
				trains.forEach(t => {
					if (!t.atStation && t.station2) {
						const list = legs.get(t.legKey) || [];
						list.push(t);
						legs.set(t.legKey, list);
					}
				});
				legs.forEach(list => list.sort((a, b) => b.fraction - a.fraction).forEach((t, i) => {
					if (i > 0) t.congestion = "Queued behind another train";
				}));
			}
		}
	};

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
		if (!t.atStation && t.speed > 0 && t.length > 0) {
			target = Math.min(0.995, t.fraction + t.speed * (now - t.received) / t.length);
		}
		if (t.displayFraction == null) {
			t.displayFraction = target;
		}
		// ease towards the predicted position so corrections from the server never jump
		t.displayFraction += (target - t.displayFraction) * Math.min(1, dt / 250);
		const pts = polylineFor(t);
		if (pts) {
			return pointAlong(pts, t.displayFraction);
		}
		if (t.x != null) {
			return {x: t.x, z: t.z, angle: null};
		}
		return null;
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
				const badge = hovered ? null : hitBadge(e.clientX, e.clientY);
				if (badge) {
					showBadgeTooltip(badge, e.clientX, e.clientY);
				} else {
					showTooltip(hovered, e.clientX, e.clientY);
				}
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

	const hitBadge = (cx, cy) => {
		let best = null, bestDistance = BADGE / 2 + 3;
		badges.forEach(b => {
			const d = Math.max(Math.abs(b.x - cx), Math.abs(b.y - cy));
			if (d < bestDistance) {
				bestDistance = d;
				best = b;
			}
		});
		return best;
	};

	const showBadgeTooltip = (b, cx, cy) => {
		tooltip.innerHTML =
			`<div style="display:flex;align-items:center;gap:8px"><span style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:4px;background:#1565c0;color:#fff;font-size:13px">♿</span>` +
			`<b>${esc(cleanName(b.station.name, true))}</b></div><div style="opacity:.85;margin-top:3px">Step-free access: this station has a lift</div>`;
		tooltip.style.display = "block";
		const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
		tooltip.style.left = Math.min(window.innerWidth - w - 8, cx + 14) + "px";
		tooltip.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, cy - h - 12)) + "px";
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
			(t.congestion ? `<div style="color:#ff8a80;font-weight:600">⚠ ${esc(t.congestion)}</div>` : "") +
			`<div style="opacity:.75">${t.atStation ? "Stopped" : kmh + " km/h"} · ${t.cars} car${t.cars === 1 ? "" : "s"}</div>`;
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

		// wheelchair badges beside accessible stations, just above and to the right of the station
		badges = [];
		if (accessible.size > 0) {
			const size = Math.max(12, Math.min(18, BADGE * Math.sqrt(Math.max(0.5, cam.zoom))));
			const offset = size * 0.5 + 5;
			stations().forEach(station => {
				if (!accessible.has(station.id)) {
					return;
				}
				const sx = (station.x - cam.position.x) * cam.zoom + w2 + offset;
				const sy = (station.z + cam.position.y) * cam.zoom + h2 - offset;
				if (sx < -20 || sy < -20 || sx > rect.width + 20 || sy > rect.height + 20) {
					return;
				}
				badges.push({station, x: sx + rect.left, y: sy + rect.top, sx, sy, size});
			});
			// when zoomed far out, badges that would pile up on each other are thinned out
			const shown = [];
			badges = badges.filter(b => {
				if (shown.some(o => Math.abs(o.sx - b.sx) < b.size && Math.abs(o.sy - b.sy) < b.size)) {
					return false;
				}
				shown.push(b);
				return true;
			});
			badges.forEach(b => drawAccessible(b.sx, b.sy, b.size, false));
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
			// the bullet: a circle that runs out into a point towards where the train is heading
			ctx.beginPath();
			if (angle != null) {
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
