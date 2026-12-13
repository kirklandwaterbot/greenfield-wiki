// Article media viewer. A modal dialog provides focus trapping and makes the page behind it inert.
(() => {
	const article = document.querySelector(".content > .body");
	if (!article || typeof HTMLDialogElement === "undefined") return;
	const images = [...article.querySelectorAll("img")].filter(img => {
		if (img.matches(".chip-img") || img.closest(".bullet-grid, button, [data-no-viewer]")) return false;
		const link = img.closest("a");
		return !link || link.href === img.src || /\.(png|jpe?g|gif|webp|svg)(?:[?#]|$)/i.test(link.href);
	});
	if (!images.length) return;
	const viewer = document.createElement("dialog");
	viewer.className = "media-viewer";
	viewer.setAttribute("aria-label", "Image viewer");
	viewer.innerHTML = `<div class="mv-stage">
		<img class="mv-image" alt="">
		<p class="mv-error" role="status" hidden>Unable to load this image. Try opening the original below.</p>
		<div class="mv-tools"><span class="mv-count" aria-live="polite"></span><button type="button" class="mv-close" aria-label="Close image viewer" title="Close (Escape)" autofocus>×</button><button type="button" class="mv-fullscreen" aria-label="Enter fullscreen" title="Fullscreen">⛶</button></div>
		<button type="button" class="mv-prev" aria-label="Previous image" title="Previous image (Left arrow)">‹</button>
		<button type="button" class="mv-next" aria-label="Next image" title="Next image (Right arrow)">›</button>
	</div><div class="mv-footer"><p class="mv-caption"></p><a class="mv-download" download>Download</a><a class="mv-original" target="_blank" rel="noopener">Open original ↗</a></div>`;
	document.body.append(viewer);
	const get = name => viewer.querySelector(".mv-" + name);
	const photo = get("image"), caption = get("caption"), full = get("fullscreen");
	let current = 0, trigger = null, viewerFullscreen = false;
	const show = index => {
		current = (index + images.length) % images.length;
		const source = images[current];
		const label = source.closest("figure, td, .thumb")?.querySelector("figcaption, .ib-caption, .thumbcaption")?.textContent.trim()
			|| source.alt || document.querySelector(".firstHeading")?.textContent || "Image";
		const link = source.closest("a");
		const url = link ? link.href : source.currentSrc || source.src;
		get("error").hidden = true;
		photo.hidden = false;
		photo.alt = label;
		photo.src = url;
		caption.textContent = label;
		get("count").textContent = `${current + 1} / ${images.length}`;
		get("original").href = url;
		const dl = get("download");
		if (/\.svg(?:[?#]|$)/i.test(url)) {
			const pngName = (url.split(/[?#]/)[0].split("/").pop() || "image").replace(/\.svg$/i, "") + ".png";
			dl.dataset.svgUrl = url;
			dl.download = pngName;
			dl.href = url.replace(/\.svg(?=[?#]|$)/i, ".png");
		} else {
			delete dl.dataset.svgUrl;
			dl.setAttribute("download", "");
			dl.href = url;
		}
		get("prev").hidden = get("next").hidden = images.length < 2;
	};
	const triggerDownload = (href, name) => {
		const a = document.createElement("a");
		a.href = href;
		a.download = name;
		document.body.append(a);
		a.click();
		a.remove();
	};
	get("download").addEventListener("click", async e => {
		const dl = e.currentTarget;
		const svgUrl = dl.dataset.svgUrl;
		if (!svgUrl || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		const filename = dl.download || "image.png";
		try {
			const img = new Image();
			img.crossOrigin = "anonymous";
			await new Promise((resolve, reject) => {
				img.onload = resolve;
				img.onerror = reject;
				img.src = svgUrl;
			});
			const nw = img.naturalWidth || 300;
			const nh = img.naturalHeight || 300;
			const maxDim = 1200;
			const scale = maxDim / Math.max(nw, nh);
			const canvas = document.createElement("canvas");
			canvas.width = Math.max(1, Math.round(nw * scale));
			canvas.height = Math.max(1, Math.round(nh * scale));
			canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("PNG export failed");
			const objUrl = URL.createObjectURL(blob);
			triggerDownload(objUrl, filename);
			setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
		} catch (_) {
			triggerDownload(dl.href, filename);
		}
	});
	photo.addEventListener("error", () => { photo.hidden = true; get("error").hidden = false; });
	const open = (index, element) => {
		trigger = element;
		show(index);
		viewer.showModal();
		document.documentElement.classList.add("media-viewer-open");
	};
	images.forEach((img, index) => {
		const target = img.closest("a") || img;
		img.classList.add("media-viewable");
		if (target === img) {
			img.tabIndex = 0;
			img.setAttribute("role", "button");
			img.setAttribute("aria-label", `Enlarge image: ${img.alt || document.querySelector(".firstHeading")?.textContent || "image"}`);
		}
		target.setAttribute("aria-haspopup", "dialog");
		target.addEventListener("click", e => {
			if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
			e.preventDefault(); open(index, target);
		});
		target.addEventListener("keydown", e => {
			if (e.key === " " || (e.key === "Enter" && target === img)) { e.preventDefault(); open(index, target); }
		});
	});
	get("close").addEventListener("click", () => viewer.close());
	get("prev").addEventListener("click", () => show(current - 1));
	get("next").addEventListener("click", () => show(current + 1));
	viewer.addEventListener("keydown", e => {
		if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show(current + (e.key === "ArrowLeft" ? -1 : 1)); }
		if (e.key === "Tab") {
			const controls = [...viewer.querySelectorAll("button, a[href]")].filter(el => !el.hidden);
			const first = controls[0], last = controls[controls.length - 1];
			if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
			else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		}
	});
	viewer.addEventListener("close", () => {
		if (viewerFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
		document.documentElement.classList.remove("media-viewer-open");
		trigger?.focus({preventScroll: true});
	});
	full.hidden = !document.fullscreenEnabled;
	full.addEventListener("click", async () => {
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			else { await document.documentElement.requestFullscreen(); viewerFullscreen = true; }
		} catch (_) { full.hidden = true; }
	});
	document.addEventListener("fullscreenchange", () => {
		if (!document.fullscreenElement) viewerFullscreen = false;
		const label = document.fullscreenElement ? "Exit fullscreen" : "Enter fullscreen";
		full.setAttribute("aria-label", label); full.title = label;
	});
})();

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
