// Simulated live data for the system map (assets/system-map), worked out from the timetable the game uploads when the
// world closes. The game's schedule repeats: a train leaving its siding at time d reaches a stop at
// d + stop.start + k * period for any whole k, so arrivals, departures and journeys can be worked out for any time,
// even with the world closed. Nothing here is "real time": deviations are always 0.
"use strict";

const ARRIVALS_WINDOW = 2 * 3600e3;
const DIRECTIONS_WINDOW = 4 * 3600e3;
const WALK_MS_PER_BLOCK = 250; // 4 blocks a second
const CHANGE_MS = 90e3; // time allowed to change trains

const cache = new WeakMap();
// A repeating schedule's departures can run past the end of its period; folded back in, some land a few seconds
// from another train's and would draw two trains on top of each other. In the game the second one only follows
// when the line is clear, so keep one train per slot: drop departures closer than 40% of the usual gap (at least 15 s).
const spread = siding => {
	const period = siding.period;
	const folded = siding.departures.map(d => ((d % period) + period) % period).sort((a, b) => a - b);
	const minGap = Math.max(15000, 0.4 * period / folded.length);
	const kept = [];
	for (const d of folded) if (!kept.length || d - kept[kept.length - 1] >= minGap) kept.push(d);
	while (kept.length > 1 && kept[0] + period - kept[kept.length - 1] < minGap) kept.pop();
	return {...siding, departures: kept};
};


const toLong = hex => {
	try {
		return Number(BigInt.asIntN(64, BigInt("0x" + hex)));
	} catch (e) {
		return 0;
	}
};

function model(dim) {
	let m = cache.get(dim);
	if (m) return m;
	const sar = dim.stationsAndRoutes || {routes: [], stations: []};
	const tt = dim.timetable || {platforms: {}, sidings: []};
	const stations = new Map();
	for (const s of sar.stations || []) stations.set(s.id, {id: s.id, name: s.name, connections: s.connections || [], xs: [], zs: []});
	const routes = new Map();
	for (const r of sar.routes || []) {
		routes.set(r.id, r);
		for (const rs of r.stations || []) {
			const st = stations.get(rs.id);
			if (st) {
				st.xs.push(rs.x);
				st.zs.push(rs.z);
			}
		}
	}
	for (const st of stations.values()) {
		st.x = st.xs.length ? st.xs.reduce((a, b) => a + b, 0) / st.xs.length : NaN;
		st.z = st.zs.length ? st.zs.reduce((a, b) => a + b, 0) / st.zs.length : NaN;
	}
	const platforms = new Map(Object.entries(tt.platforms || {}).map(([id, [station, name]]) => [id, {station, name}]));
	const sidings = (tt.sidings || []).filter(s => s.period > 0 && s.departures && s.departures.length && s.trips && s.trips.length).map(spread);
	m = {stations, routes, platforms, sidings, hasTimetable: sidings.length > 0};
	cache.set(dim, m);
	return m;
}

const destinationOf = (m, route, stop) => {
	if (stop[3]) return stop[3];
	const last = route && route.stations && route.stations[route.stations.length - 1];
	const st = last && m.stations.get(last.id);
	return st ? st.name : "";
};

/** Every time a stop is served between from and to: calls fn(arrival, departure, departureIndex, k). */
function each(siding, stop, from, to, fn) {
	const period = siding.period;
	siding.departures.forEach((d, departureIndex) => {
		const base = d + stop[1];
		let k = Math.ceil((from - base) / period);
		for (let arrival = base + k * period; arrival <= to; k++, arrival += period) {
			fn(arrival, d + stop[2] + k * period, departureIndex, k);
		}
	});
}

function arrivals(dim, body, now) {
	const m = model(dim);
	const wanted = new Set([...(body.stationIdsHex || []), ...(body.stationIds || []).map(n => BigInt.asUintN(64, BigInt(n)).toString(16).toUpperCase().padStart(16, "0"))]);
	const platformIds = new Set([...m.platforms].filter(([, p]) => wanted.has(p.station)).map(([id]) => id));
	for (const id of body.platformIdsHex || []) platformIds.add(id);
	const perPlatform = Math.max(1, Number(body.maxCountPerPlatform) || 5);
	const byPlatform = new Map();
	for (const siding of m.sidings) {
		for (const trip of siding.trips) {
			const route = m.routes.get(trip.route);
			if (!route) continue;
			trip.stops.forEach((stop, index) => {
				if (!platformIds.has(stop[0])) return;
				const platform = m.platforms.get(stop[0]) || {name: ""};
				each(siding, stop, now - 30e3, now + ARRIVALS_WINDOW, (arrival, departure, departureIndex) => {
					if (departure < now - 10e3) return;
					const list = byPlatform.get(stop[0]) || [];
					list.push({
						destination: destinationOf(m, route, stop),
						arrival, departure, deviation: 0, realtime: false, departureIndex,
						isTerminating: index === trip.stops.length - 1,
						routeId: toLong(route.id), routeName: route.name, routeNumber: route.number || "", routeColor: route.color,
						circularState: route.circularState || "NONE",
						platformId: toLong(stop[0]), platformName: platform.name, cars: [],
					});
					byPlatform.set(stop[0], list);
				});
			});
		}
	}
	const out = [];
	for (const list of byPlatform.values()) out.push(...list.sort((a, b) => a.arrival - b.arrival).slice(0, perPlatform));
	const total = Number(body.maxCountTotal) || 0;
	out.sort((a, b) => a.arrival - b.arrival);
	return {currentTime: now, arrivals: total > 0 ? out.slice(0, total) : out};
}

function departures(dim, now) {
	const m = model(dim);
	const byRoute = new Map();
	for (const siding of m.sidings) {
		for (const trip of siding.trips) {
			if (!m.routes.has(trip.route) || !trip.stops.length) continue;
			each(siding, trip.stops[0], now - siding.period, now + ARRIVALS_WINDOW, (arrival, departure) => {
				if (departure < now) return;
				const list = byRoute.get(trip.route) || [];
				list.push(departure - now);
				byRoute.set(trip.route, list);
			});
		}
	}
	return {
		cachedResponseTime: now,
		departures: [...byRoute].map(([id, list]) => ({id, departures: [{deviation: 0, departures: list.sort((a, b) => a - b)}]})),
	};
}

/** Closest station (that trains stop at) to a block position. */
function nearestStation(m, x, z, served) {
	let best = null, bestDistance = Infinity;
	for (const st of m.stations.values()) {
		if (!served.has(st.id) || Number.isNaN(st.x)) continue;
		const d = Math.hypot(st.x - x, st.z - z);
		if (d < bestDistance) {
			bestDistance = d;
			best = st;
		}
	}
	return best;
}

/** Earliest-arrival journey (connection scan) from the start position's station to the end position's. */
function directions(dim, body, now) {
	const m = model(dim);
	const start = now;
	const end = now + DIRECTIONS_WINDOW;
	// every hop of every train in the window
	const hops = [];
	let tripNumber = 0;
	const served = new Set();
	m.sidings.forEach(siding => {
		siding.trips.forEach(trip => {
			const route = m.routes.get(trip.route);
			if (!route || trip.stops.length < 2) return;
			const stops = trip.stops.map(stop => ({stop, platform: m.platforms.get(stop[0])})).filter(s => s.platform);
			stops.forEach(s => served.add(s.platform.station));
			siding.departures.forEach(d => {
				const firstStart = d + stops[0].stop[1];
				const span = stops[stops.length - 1].stop[2] - stops[0].stop[1];
				let k = Math.ceil((start - span - firstStart) / siding.period);
				for (let t = firstStart + k * siding.period; t <= end; k++, t += siding.period) {
					const id = tripNumber++;
					const offset = d + k * siding.period;
					for (let i = 0; i + 1 < stops.length; i++) {
						const a = stops[i], b = stops[i + 1];
						const dep = offset + a.stop[2], arr = offset + b.stop[1];
						if (dep < start || dep > end || a.platform.station === b.platform.station) continue;
						hops.push({trip: id, route: trip.route, from: a.platform.station, to: b.platform.station, fromPlatform: a.platform.name, toPlatform: b.platform.name, dep, arr});
					}
				}
			});
		});
	});
	hops.sort((a, b) => a.dep - b.dep || a.arr - b.arr);

	const from = nearestStation(m, Number(body.startPositionX), Number(body.startPositionZ), served);
	const to = nearestStation(m, Number(body.endPositionX), Number(body.endPositionZ), served);
	if (!from || !to || from.id === to.id) return emptyDirections([]);

	const earliest = new Map([[from.id, start]]);
	const via = new Map(); // station -> {hop index of the ride's last hop, boarded hop index} or {walkFrom, distance}
	const boarded = new Map(); // trip -> hop index where it was boarded
	const walk = (stationId, time) => {
		const st = m.stations.get(stationId);
		if (!st) return;
		for (const other of st.connections) {
			const o = m.stations.get(other);
			if (!o || Number.isNaN(o.x) || Number.isNaN(st.x)) continue;
			const distance = Math.round(Math.hypot(o.x - st.x, o.z - st.z));
			const t = time + distance * WALK_MS_PER_BLOCK;
			if (t < (earliest.get(other) ?? Infinity)) {
				earliest.set(other, t);
				via.set(other, {walkFrom: stationId, distance, start: time, end: t});
			}
		}
	};
	walk(from.id, start);
	for (let i = 0; i < hops.length; i++) {
		const h = hops[i];
		if (h.dep > (earliest.get(to.id) ?? Infinity)) break;
		const onBoard = boarded.has(h.trip);
		if (!onBoard && (earliest.get(h.from) ?? Infinity) + (h.from === from.id ? 0 : CHANGE_MS) > h.dep) continue;
		if (!onBoard) boarded.set(h.trip, i);
		if (h.arr < (earliest.get(h.to) ?? Infinity)) {
			earliest.set(h.to, h.arr);
			via.set(h.to, {ride: i, board: boarded.get(h.trip)});
			walk(h.to, h.arr);
		}
	}
	if (!via.has(to.id)) return emptyDirections([]);

	// back from the destination
	const legs = [];
	let at = to.id;
	for (let guard = 0; at !== from.id && guard < 500; guard++) {
		const v = via.get(at);
		if (!v) return emptyDirections([]);
		if (v.walkFrom) {
			legs.push([{routeId: "", startStationId: v.walkFrom, endStationId: at, startPlatformName: "", endPlatformName: "", startTime: v.start, endTime: v.end, walkingDistance: v.distance}]);
			at = v.walkFrom;
		} else {
			const trip = hops[v.ride].trip;
			const tripHops = [];
			for (let j = v.board; j <= v.ride; j++) {
				if (hops[j].trip === trip) tripHops.push(hops[j]);
			}
			// get on as late as possible: at the last stop of this train that could be reached in time
			// (earliest-arrival search alone can board early and ride round a loop for nothing)
			let first = 0;
			for (let j = tripHops.length - 1; j > 0; j--) {
				const change = tripHops[j].from === from.id ? 0 : CHANGE_MS;
				if (tripHops[j].from !== to.id && (earliest.get(tripHops[j].from) ?? Infinity) + change <= tripHops[j].dep && tripHops[j].from !== at) {
					first = j;
					break;
				}
			}
			legs.push(tripHops.slice(first).map(h => ({routeId: h.route, startStationId: h.from, endStationId: h.to, startPlatformName: h.fromPlatform, endPlatformName: h.toPlatform, startTime: h.dep, endTime: h.arr, walkingDistance: 0})));
			at = tripHops[first].from;
		}
	}
	return emptyDirections(legs.reverse().flat());
}

function emptyDirections(connections) {
	return {connections, totalRefreshGraphTime: 0, totalRefreshArrivalsTime: 0, totalPathFindingTime: 0, longestRefreshGraphTime: 0, longestRefreshArrivalsTime: 0, longestPathFindingTime: 0};
}

module.exports = {model, arrivals, departures, directions};
