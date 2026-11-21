// Greenfield Wiki: search suggestions, search results, random page, sortable tables
(function () {
	let indexPromise = null;
	const getIndex = () => indexPromise || (indexPromise = fetch("/search-index.json").then(r => r.json()).catch(() => []));
	const kindLabel = {station: "station", line: "line", manual: "article"};
	const fold = s => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

	function search(index, q) {
		q = fold(q.trim());
		if (!q) return [];
		const scored = [];
		for (const p of index) {
			const t = fold(p.t);
			let score = -1;
			if (t === q) score = 0;
			else if (t.startsWith(q)) score = 1;
			else if (t.split(/[\s_(]+/).some(w => w.startsWith(q))) score = 2;
			else if (t.includes(q)) score = 3;
			if (score >= 0) scored.push([score, t.length, p]);
		}
		return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
	}

	// Search box suggestions
	const form = document.querySelector(".search");
	if (form) {
		const input = form.querySelector("input");
		const list = form.querySelector(".suggest");
		let results = [], sel = -1;
		const render = () => {
			list.innerHTML = results.slice(0, 10).map((p, i) => `<li class="${i === sel ? "sel" : ""}"><a href="${p.u}">${p.t.replace(/[&<>]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"}[c]))}<small>${kindLabel[p.k] || ""}</small></a></li>`).join("");
			list.classList.toggle("open", results.length > 0);
		};
		input.addEventListener("input", async () => {
			const index = await getIndex();
			results = search(index, input.value);
			sel = -1;
			render();
		});
		input.addEventListener("keydown", e => {
			if (e.key === "ArrowDown") { sel = Math.min(sel + 1, Math.min(results.length, 10) - 1); render(); e.preventDefault(); }
			else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, -1); render(); e.preventDefault(); }
			else if (e.key === "Escape") { list.classList.remove("open"); }
		});
		form.addEventListener("submit", async e => {
			const index = await getIndex();
			const hits = search(index, input.value);
			const target = sel >= 0 ? results[sel] : hits.find(p => fold(p.t) === fold(input.value.trim()));
			if (target) { e.preventDefault(); location.href = target.u; }
		});
		document.addEventListener("click", e => { if (!form.contains(e.target)) list.classList.remove("open"); });
	}

	// Special:Search
	const out = document.getElementById("search-results");
	if (out) {
		const q = new URLSearchParams(location.search).get("q") || "";
		if (form) form.querySelector("input").value = q;
		getIndex().then(index => {
			const hits = search(index, q);
			const create = "Create the page \"" + q + "\"";
			out.innerHTML = (hits.length ? `<p>${hits.length} result${hits.length === 1 ? "" : "s"} for <b>${q.replace(/</g, "&lt;")}</b>:</p><ul>` +
				hits.slice(0, 200).map(p => `<li><a href="${p.u}">${p.t.replace(/</g, "&lt;")}</a> <small style="color:#54595d">${kindLabel[p.k] || ""}</small></li>`).join("") + "</ul>"
				: `<p>There were no results matching <b>${q.replace(/</g, "&lt;")}</b>.</p>`) +
				(document.querySelector('a[href*="/new/"]') ? `<p><a href="${document.querySelector('a[href*="/new/"]').href.replace(/filename=[^&]*/, "filename=" + encodeURIComponent(q.trim().replace(/\s+/g, "_") + ".md")).replace(/value=[^&]*/, "value=" + encodeURIComponent("---\ntitle: " + q.trim() + "\ncategories: []\n---\n\n'''" + q.trim() + "''' is ...\n"))}" class="new">${create.replace(/</g, "&lt;")}</a></p>` : "");
		});
	}

	// Special:Random
	if (document.getElementById("random-msg")) {
		getIndex().then(index => {
			const pool = index.filter(p => p.k);
			if (pool.length) location.replace(pool[Math.floor(Math.random() * pool.length)].u);
		});
	}

	// Sortable tables
	document.querySelectorAll("table.sortable").forEach(table => {
		table.querySelectorAll("th").forEach((th, col) => {
			let asc = true;
			th.addEventListener("click", () => {
				const body = table.tBodies[0];
				const rows = [...body.rows];
				const val = r => (r.cells[col] && r.cells[col].innerText.trim()) || "";
				rows.sort((a, b) => {
					const x = val(a), y = val(b), nx = parseFloat(x), ny = parseFloat(y);
					const c = !isNaN(nx) && !isNaN(ny) && /^-?[\d.]+$/.test(x) && /^-?[\d.]+$/.test(y) ? nx - ny : x.localeCompare(y, undefined, {numeric: true});
					return asc ? c : -c;
				});
				asc = !asc;
				rows.forEach(r => body.appendChild(r));
			});
		});
	});
})();
