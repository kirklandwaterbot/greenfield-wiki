// Transitica Wiki: search suggestions, search results, random page, sortable and filterable tables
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
			// ?go=1 (links from the station tracker sheet): go straight to the page when exactly one title matches
			if (new URLSearchParams(location.search).get("go") === "1") {
				const want = q.trim().toLowerCase();
				const exact = hits.filter(p => {
					const t = p.t.toLowerCase();
					return t === want || t === want + " station" || t === want + " (station)";
				});
				if (exact.length === 1) {
					location.replace(exact[0].u);
					return;
				}
			}
			const create = "Create the page \"" + q + "\"";
			out.innerHTML = (hits.length ? `<p>${hits.length} result${hits.length === 1 ? "" : "s"} for <b>${q.replace(/</g, "&lt;")}</b>:</p><ul>` +
				hits.slice(0, 200).map(p => `<li><a href="${p.u}">${p.t.replace(/</g, "&lt;")}</a> <small style="color:#54595d">${kindLabel[p.k] || ""}</small></li>`).join("") + "</ul>"
				: `<p>There were no results matching <b>${q.replace(/</g, "&lt;")}</b>.</p>`) +
				`<p><a href="/wiki/${encodeURIComponent(q.trim().replace(/\s+/g, "_"))}?action=edit" class="new">${create.replace(/</g, "&lt;")}</a></p>`;
		});
	}

	// Special:Random
	if (document.getElementById("random-msg")) {
		getIndex().then(index => {
			const pool = index.filter(p => p.k && p.k !== "redirect");
			if (pool.length) location.replace(pool[Math.floor(Math.random() * pool.length)].u);
		});
	}

	// Sortable tables: click a heading to sort (again to reverse)
	const cellText = (r, col) => (r.cells[col] && r.cells[col].innerText.trim()) || "";
	const isNum = x => /^-?[\d,.]+$/.test(x);
	const compare = (x, y) => isNum(x) && isNum(y) ? parseFloat(x.replace(/,/g, "")) - parseFloat(y.replace(/,/g, "")) : x.localeCompare(y, undefined, {numeric: true, sensitivity: "base"});
	document.querySelectorAll("table.sortable").forEach(table => {
		const head = table.tHead ? table.tHead.rows[0] : table.rows[0];
		[...head.cells].forEach((th, col) => {
			let asc = true;
			th.addEventListener("click", e => {
				if (e.target.closest("input,select,button")) return;
				const body = table.tBodies[0];
				const rows = [...body.rows].filter(r => r !== head);
				rows.sort((a, b) => (asc ? 1 : -1) * compare(cellText(a, col), cellText(b, col)));
				[...head.cells].forEach(c => c.removeAttribute("aria-sort"));
				th.setAttribute("aria-sort", asc ? "ascending" : "descending");
				asc = !asc;
				rows.forEach(r => body.appendChild(r));
			});
		});
	});

	// Filterable tables (class "filterable"): a search box, a filter under every heading
	// (a drop-down when a column has few values; text otherwise, where numbers also take >10, <-5, 10..50), and CSV download
	document.querySelectorAll("table.filterable").forEach((table, n) => {
		const head = table.tHead ? table.tHead.rows[0] : table.rows[0];
		const body = table.tBodies[0];
		const rows = [...body.rows].filter(r => r !== head);
		const cols = head.cells.length;
		const filterRow = document.createElement("tr");
		filterRow.className = "filters";
		const tests = [];
		for (let c = 0; c < cols; c++) {
			const td = document.createElement("th");
			const values = [...new Set(rows.map(r => cellText(r, c)))].sort(compare);
			let input;
			if (values.length <= 40 && values.length < rows.length / 2) {
				input = document.createElement("select");
				input.innerHTML = `<option value="">(all)</option>` + values.map(v => `<option>${v.replace(/&/g, "&amp;").replace(/</g, "&lt;") || "(blank)"}</option>`).join("");
				tests[c] = (text, v) => !v || (v === "(blank)" ? text === "" : text === v);
			} else {
				input = document.createElement("input");
				input.type = "search";
				input.placeholder = "Filter";
				tests[c] = (text, v) => {
					if (!v) return true;
					const range = v.match(/^\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)\s*$/);
					const cmp = v.match(/^\s*([<>]=?)\s*(-?[\d.]+)\s*$/);
					const num = parseFloat(text.replace(/,/g, ""));
					if (range) return num >= parseFloat(range[1]) && num <= parseFloat(range[2]);
					if (cmp) {
						const k = parseFloat(cmp[2]);
						return cmp[1] === ">" ? num > k : cmp[1] === ">=" ? num >= k : cmp[1] === "<" ? num < k : num <= k;
					}
					return text.toLowerCase().includes(v.toLowerCase());
				};
			}
			input.setAttribute("aria-label", "Filter " + head.cells[c].innerText.trim());
			input.addEventListener("input", apply);
			td.appendChild(input);
			filterRow.appendChild(td);
		}
		head.parentNode.insertBefore(filterRow, head.nextSibling);
		const bar = document.createElement("div");
		bar.className = "table-tools";
		bar.innerHTML = `<input type="search" placeholder="Search this table" aria-label="Search this table"><span class="count"></span><button type="button" class="clear">Clear filters</button><button type="button" class="csv">Download CSV</button>`;
		const anchor = table.parentNode.classList.contains("table-scroll") ? table.parentNode : table;
		anchor.parentNode.insertBefore(bar, anchor);
		filterRow.querySelectorAll("th").forEach(th => th.style.top = head.offsetHeight + "px");
		const search = bar.querySelector("input"), count = bar.querySelector(".count");
		search.addEventListener("input", apply);
		bar.querySelector(".clear").addEventListener("click", () => {
			search.value = "";
			filterRow.querySelectorAll("input,select").forEach(i => i.value = "");
			apply();
		});
		bar.querySelector(".csv").addEventListener("click", () => {
			const q = s => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
			const shown = [...body.rows].filter(r => r !== head && rows.includes(r) && r.style.display !== "none");
			const csv = [[...head.cells].map(c => q(c.innerText.trim())).join(","), ...shown.map(r => [...r.cells].map(c => q(c.innerText.trim())).join(","))].join("\r\n");
			const a = document.createElement("a");
			a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], {type: "text/csv"}));
			a.download = (document.title.split(" - ")[0] || "table").replace(/[^\w-]+/g, "_") + ".csv";
			a.click();
		});
		function apply() {
			const inputs = [...filterRow.querySelectorAll("input,select")].map(i => i.value);
			const q = search.value.trim().toLowerCase();
			let shown = 0;
			rows.forEach(r => {
				const ok = inputs.every((v, c) => tests[c](cellText(r, c), v)) && (!q || r.innerText.toLowerCase().includes(q));
				r.style.display = ok ? "" : "none";
				if (ok) shown++;
			});
			count.textContent = shown === rows.length ? `${rows.length} rows` : `${shown} of ${rows.length} rows`;
		}
		apply();
	});
})();

// "Copy" next to a /tp command (station infoboxes)
document.addEventListener("click", e => {
	const btn = e.target.closest && e.target.closest(".tp-copy");
	if (!btn) return;
	const code = btn.parentElement.querySelector(".tp-cmd");
	if (!code) return;
	const text = code.textContent.trim();
	const icon = btn.innerHTML, title = btn.getAttribute("aria-label") || "Copy"; const done = ok => { btn.classList.add(ok ? "done" : "fail"); btn.title = ok ? "Copied" : "Select it and copy it"; setTimeout(() => { btn.classList.remove("done", "fail"); btn.title = title; btn.innerHTML = icon; }, 1500); if (ok) btn.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>'; };
	if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
	else {
		const r = document.createRange(); r.selectNodeContents(code); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
		try { done(document.execCommand("copy")); } catch (err) { done(false); }
	}
});

// infobox track layout: [hide] / [show]
document.addEventListener("click", e => {
	const b = e.target.closest && e.target.closest(".tl-toggle");
	if (!b) return;
	const row = b.closest("tr") && b.closest("tr").nextElementSibling;
	if (!row) return;
	const hide = !row.hidden;
	row.hidden = hide;
	b.textContent = hide ? "[show]" : "[hide]";
	b.setAttribute("aria-expanded", String(!hide));
});

// light / dark mode (the choice is shared with the track map)
(() => {
	const b = document.querySelector(".theme-toggle");
	const set = t => {
		document.documentElement.dataset.theme = t;
		if (b) { b.textContent = t === "dark" ? "☀" : "☾"; b.title = t === "dark" ? "Light mode" : "Dark mode"; }
	};
	set(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
	if (b) b.addEventListener("click", () => {
		const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
		set(t);
		try { localStorage.setItem("gf-theme", t); } catch (e) { /* storage off */ }
	});
})();

// loop maps: shrink to fit the page width (they are drawn at full size and can be wider than the article)
(function () {
	const fit = () => {
		for (const m of document.querySelectorAll(".loopmap")) {
			const wrap = m.parentElement;
			const w = parseFloat(m.style.width) || m.offsetWidth;
			const z = Math.max(0.85, Math.min(1, (wrap.clientWidth - 2) / w)); // never so small it cannot be read: scroll instead
			m.style.zoom = z < 0.999 ? String(z) : "";
		}
	};
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fit); else fit();
	window.addEventListener("resize", fit);
})();
