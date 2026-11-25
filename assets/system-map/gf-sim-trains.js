// Transitica Wiki: simulated trains for the system map. With "Simulate trains" on, every train in service is worked
// out from the timetable the game uploads (see lib/simulate.js for the same maths on the server): a train leaving its
// siding at time d reaches a stop at d + stop.start + k * period. gf-tracker.js draws them as line bullets pointing
// the way they're going.
"use strict";
(() => {
	let data = null, loading = null;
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

	const load = () => loading || (loading = Promise.all([
		fetch("/system-map/api/timetable?dimension=0").then(r => r.ok ? r.json() : null),
		fetch("/system-map/api/stations-and-routes?dimension=0").then(r => r.ok ? r.json() : null),
	]).then(([timetable, sar]) => {
		const tt = timetable && timetable.data, routesData = sar && sar.data;
		if (!tt || !routesData) return null;
		const stations = new Map();
		for (const s of routesData.stations || []) stations.set(s.id, {name: s.name, xs: [], zs: []});
		const routes = new Map();
		for (const r of routesData.routes || []) {
			routes.set(r.id, r);
			for (const rs of r.stations || []) {
				const s = stations.get(rs.id);
				if (s) {
					s.xs.push(rs.x);
					s.zs.push(rs.z);
				}
			}
		}
		for (const s of stations.values()) {
			s.x = s.xs.length ? s.xs.reduce((a, b) => a + b, 0) / s.xs.length : NaN;
			s.z = s.zs.length ? s.zs.reduce((a, b) => a + b, 0) / s.zs.length : NaN;
		}
		const platforms = new Map(Object.entries(tt.platforms || {}).map(([id, [station, name]]) => [id, {station, name}]));
		const sidings = (tt.sidings || []).filter(s => s.period > 0 && s.departures && s.departures.length && s.trips && s.trips.length).map(spread).map(siding => ({
			...siding,
			trips: siding.trips.map(trip => ({route: routes.get(trip.route), stops: trip.stops.map(stop => ({stop, platform: platforms.get(stop[0])})).filter(s => s.platform)}))
				.filter(trip => trip.route && trip.stops.length > 1),
		}));
		data = {stations, sidings};
		return data;
	}).catch(() => {
		loading = null;
		return null;
	}));

	const destination = (route, stop) => {
		if (stop[3]) return stop[3];
		const last = route.stations && route.stations[route.stations.length - 1];
		const s = last && data.stations.get(last.id);
		return s ? s.name : "";
	};

	const vehicles = () => {
		if (!data) return load().then(() => data ? vehicles() : []);
		const now = Date.now();
		const out = [];
		data.sidings.forEach((siding, sidingIndex) => {
			siding.trips.forEach((trip, tripIndex) => {
				const stops = trip.stops;
				const first = stops[0].stop[1], last = stops[stops.length - 1].stop[2];
				siding.departures.forEach((d, departureIndex) => {
					// every run of this trip that is under way now
					for (let k = Math.floor((now - d - first) / siding.period); d + first + k * siding.period <= now; k--) {
						const offset = d + k * siding.period;
						if (offset + last < now) break;
						for (let i = 0; i < stops.length; i++) {
							const here = stops[i], next = stops[i + 1];
							const arrive = offset + here.stop[1], leave = offset + here.stop[2];
							const s1 = data.stations.get(here.platform.station);
							let entry = null;
							if (now >= arrive && now <= leave) {
								const s2 = next ? data.stations.get(next.platform.station) : null;
								entry = {station1: here.platform.station, station2: next ? next.platform.station : "", fraction: 0, speed: 0, atStation: true, terminating: !next, s1, s2};
							} else if (next && now > leave && now < offset + next.stop[1]) {
								const s2 = data.stations.get(next.platform.station);
								const time = offset + next.stop[1] - leave;
								const length = s1 && s2 ? Math.hypot(s2.x - s1.x, s2.z - s1.z) : 0;
								entry = {station1: here.platform.station, station2: next.platform.station, fraction: (now - leave) / time, speed: length / time, length, atStation: false, terminating: false, s1, s2};
							}
							if (entry) {
								const route = trip.route;
								out.push({
									id: `${sidingIndex}_${tripIndex}_${departureIndex}_${k}`,
									color: route.color, name: route.name, number: route.number || "", type: route.type,
									destination: destination(route, here.stop), circular: route.circularState || "NONE",
									station1: entry.station1, station2: entry.station2 === entry.station1 ? "" : entry.station2,
									station1Name: entry.s1 ? entry.s1.name : "", station2Name: entry.s2 ? entry.s2.name : "",
									fraction: Math.max(0, Math.min(1, entry.fraction)), length: entry.length || 1, speed: entry.speed,
									terminating: entry.terminating, cars: siding.cars || 0, atStation: entry.atStation,
									x: entry.s1 ? entry.s1.x : undefined, z: entry.s1 ? entry.s1.z : undefined,
								});
								break;
							}
						}
					}
				});
			});
		});
		return out;
	};

	// Live trains: while the world is open the game sends the trains' positions to the wiki every few seconds
	// (/system-map/api/live). When there are some, they're shown instead of the simulated ones.
	let live = null, liveAt = 0, liveFetch = null;
	const fetchLive = () => {
		if (liveFetch || Date.now() - liveAt < 2500) return;
		liveFetch = fetch("/system-map/api/live", {cache: "no-store"}).then(r => r.ok ? r.json() : null).then(j => {
			const was = !!live;
			live = j && j.data && j.data.live ? j.data : null;
			liveAt = Date.now();
			window.gfLive = !!live;
			if (was !== !!live) document.dispatchEvent(new CustomEvent("gf-live", {detail: !!live}));
		}).catch(() => {
		}).finally(() => liveFetch = null);
	};
	fetchLive();
	setInterval(fetchLive, 2500);
	// carry each moving train on by how long ago the game sent it
	const liveNow = () => {
		const age = Math.max(0, Math.min(10000, Date.now() - Number(live.received || live.time)));
		return live.vehicles.map(v => {
			if (v.atStation || !(v.speed > 0) || !(v.length > 0)) return v;
			return {...v, fraction: Math.min(1, Number(v.fraction || 0) + v.speed * age / v.length)};
		});
	};

	window.gfTrackerOptions = {
		source: () => live ? liveNow() : window.gfSim ? vehicles() : [], visible: () => !!live || !!window.gfSim, button: false,
		// stations with a lift, from the game's last upload
		accessible: () => fetch("/system-map/api/accessible?dimension=0").then(r => r.ok ? r.json() : null).then(j => j && j.data || [])
	};
})();
