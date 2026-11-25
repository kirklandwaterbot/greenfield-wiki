// Fare finder on the Fares page: two station pickers you can search, filter (zone, line) and sort (name, zone, fare).
(function () {
	const box = document.querySelector(".fare-finder");
	const dataEl = document.getElementById("ff-data");
	if (!box || !dataEl) return;
	const d = JSON.parse(dataEl.textContent);
	// d.stations: [name, other names, zone index, [line index...]]; d.zones: [name, [f1, f2, f3]]; d.lines: [name, chip html]
	const fold = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
	const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
	const stations = d.stations.map(([name, other, zone, lines], i) => ({i, name, other, zone, lines, key: fold(name + " " + other + " " + d.zones[zone][0] + " " + lines.map(l => d.lines[l][0]).join(" "))}));
	const fareBetween = (a, b) => {
		const fa = d.zones[a.zone][1], fb = d.zones[b.zone][1];
		return 2 + Math.abs(fa[0] - fb[0]) + Math.abs(fa[1] - fb[1]) + Math.abs(fa[2] - fb[2]);
	};
	const chips = s => s.lines.map(l => d.lines[l][1].replace(' loading="lazy"', "")).join("");
	const zonePill = s => `<span class="ff-zone">${esc(d.zones[s.zone][0])}</span>`;
	const out = box.querySelector(".ff-out");
	const pickers = [];

	function picker(el, initial) {
		const input = el.querySelector(".ff-input"), panel = el.querySelector(".ff-panel"), list = el.querySelector(".ff-list");
		const sortBtns = el.querySelectorAll(".ff-sort button"), zoneSel = el.querySelector(".ff-zone-filter"), lineSel = el.querySelector(".ff-line-filter");
		const p = {selected: stations.find(s => s.name === initial) || stations[0], sort: "name", shown: [], active: 0};
		const show = () => { input.value = p.selected.name; el.querySelector(".ff-picked").innerHTML = zonePill(p.selected); };
		const other = () => pickers.find(q => q !== p);
		function render() {
			const q = fold(input.value.trim()), typed = input.value !== p.selected.name ? q : "";
			const zf = zoneSel.value, lf = lineSel.value, o = other();
			let shown = stations.filter(s => (!typed || typed.split(/\s+/).every(w => s.key.includes(w))) && (zf === "" || s.zone === +zf) && (lf === "" || s.lines.includes(+lf)));
			const byName = (a, b) => a.name.localeCompare(b.name);
			if (p.sort === "zone") shown.sort((a, b) => d.zones[a.zone][0].localeCompare(d.zones[b.zone][0], undefined, {numeric: true}) || byName(a, b));
			else if (p.sort === "fare" && o) shown.sort((a, b) => fareBetween(a, o.selected) - fareBetween(b, o.selected) || byName(a, b));
			else shown.sort(byName);
			p.shown = shown.slice(0, 400);
			p.active = Math.max(0, Math.min(p.active, p.shown.length - 1));
			list.innerHTML = p.shown.length ? p.shown.map((s, k) =>
				`<li role="option" data-k="${k}" class="${k === p.active ? "active" : ""}${s === p.selected ? " chosen" : ""}"><span class="ff-name">${esc(s.name)}${s.other ? `<small>${esc(s.other)}</small>` : ""}</span>` +
				`<span class="ff-meta">${chips(s)}${zonePill(s)}${p.sort === "fare" && o ? `<b class="ff-fare">$${fareBetween(s, o.selected)}</b>` : ""}</span></li>`).join("") +
				(shown.length > p.shown.length ? `<li class="ff-more">${shown.length - p.shown.length} more - type to narrow it down</li>` : "")
				: `<li class="ff-more">No station matches</li>`;
			el.querySelector(".ff-count").textContent = `${shown.length} station${shown.length === 1 ? "" : "s"}`;
		}
		function open() { panel.hidden = false; p.active = Math.max(0, p.shown.indexOf(p.selected)); render(); scrollActive(); }
		function close() { panel.hidden = true; show(); }
		function choose(s) { p.selected = s; close(); go(); }
		function scrollActive() { const li = list.querySelector("li.active"); if (li) li.scrollIntoView({block: "nearest"}); }
		input.addEventListener("focus", () => { input.select(); open(); });
		input.addEventListener("input", () => { p.active = 0; panel.hidden = false; render(); });
		input.addEventListener("keydown", e => {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				if (panel.hidden) open();
				p.active = Math.max(0, Math.min(p.shown.length - 1, p.active + (e.key === "ArrowDown" ? 1 : -1)));
				list.querySelectorAll("li[data-k]").forEach(li => li.classList.toggle("active", +li.dataset.k === p.active));
				scrollActive();
			} else if (e.key === "Enter") {
				e.preventDefault();
				if (p.shown[p.active]) choose(p.shown[p.active]);
			} else if (e.key === "Escape") {
				close();
				input.blur();
			}
		});
		list.addEventListener("mousedown", e => {
			const li = e.target.closest("li[data-k]");
			if (!li) return;
			e.preventDefault();
			choose(p.shown[+li.dataset.k]);
		});
		sortBtns.forEach(b => b.addEventListener("mousedown", e => {
			e.preventDefault();
			p.sort = b.dataset.sort;
			sortBtns.forEach(x => x.classList.toggle("on", x === b));
			render();
		}));
		[zoneSel, lineSel].forEach(sel => sel.addEventListener("change", () => { p.active = 0; render(); input.focus(); }));
		document.addEventListener("mousedown", e => { if (!panel.hidden && !el.contains(e.target)) close(); });
		p.show = show;
		show();
		return p;
	}

	function go() {
		const [a, b] = pickers.map(p => p.selected);
		if (!a || !b) return;
		const fare = fareBetween(a, b), za = d.zones[a.zone][0], zb = d.zones[b.zone][0];
		out.innerHTML = `Fare: <b>$${fare}</b> (${a.zone === b.zone ? "both in " + esc(za) : esc(za) + " to " + esc(zb)}) &middot; in Creative mode: $${Math.ceil(fare / 2)}` +
			`<br><small>That is ${(fare / 10).toFixed(1).replace(/\.0$/, "")} emeralds' worth at the ticket machine's 1-emerald rate ($10 an emerald).</small>`;
	}

	const els = box.querySelectorAll(".ff-picker");
	pickers.push(picker(els[0], d.from), picker(els[1], d.to));
	box.querySelector(".ff-swap").addEventListener("click", () => {
		const t = pickers[0].selected;
		pickers[0].selected = pickers[1].selected;
		pickers[1].selected = t;
		pickers.forEach(p => p.show());
		go();
	});
	go();
})();
