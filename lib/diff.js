// Line diff (LCS) rendered as a Wikipedia-style two-column table.
"use strict";

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function diffLines(a, b) {
	const x = a.split("\n"), y = b.split("\n");
	// trim common prefix/suffix to keep the LCS table small
	let start = 0;
	while (start < x.length && start < y.length && x[start] === y[start]) start++;
	let endX = x.length, endY = y.length;
	while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
		endX--;
		endY--;
	}
	const xs = x.slice(start, endX), ys = y.slice(start, endY);
	const n = xs.length, m = ys.length;
	const ops = [];
	if (n * m > 4_000_000) {
		xs.forEach(l => ops.push(["-", l]));
		ys.forEach(l => ops.push(["+", l]));
	} else {
		const dp = Array.from({length: n + 1}, () => new Uint32Array(m + 1));
		for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = xs[i] === ys[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		let i = 0, j = 0;
		while (i < n && j < m) {
			if (xs[i] === ys[j]) {
				ops.push(["=", xs[i]]);
				i++;
				j++;
			} else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(["-", xs[i++]]);
			else ops.push(["+", ys[j++]]);
		}
		while (i < n) ops.push(["-", xs[i++]]);
		while (j < m) ops.push(["+", ys[j++]]);
	}
	return {ops, start, x, y, endX};
}

function diffTable(oldText, newText, {oldLabel = "Current version", newLabel = "Your text"} = {}) {
	const {ops, start} = diffLines(oldText.replace(/\r\n/g, "\n"), newText.replace(/\r\n/g, "\n"));
	if (!ops.some(o => o[0] !== "=")) return `<p class="diff-empty">(No difference)</p>`;
	const rows = [];
	let lineA = start + 1, lineB = start + 1;
	let pendingDel = [], pendingAdd = [];
	const flush = () => {
		const k = Math.max(pendingDel.length, pendingAdd.length);
		for (let i = 0; i < k; i++) {
			const d = pendingDel[i], a = pendingAdd[i];
			rows.push(`<tr><td class="diff-marker">${d !== undefined ? "−" : ""}</td><td class="${d !== undefined ? "diff-deletedline" : "diff-empty-cell"}">${d !== undefined ? `<div>${esc(d) || "&nbsp;"}</div>` : ""}</td>` +
				`<td class="diff-marker">${a !== undefined ? "+" : ""}</td><td class="${a !== undefined ? "diff-addedline" : "diff-empty-cell"}">${a !== undefined ? `<div>${esc(a) || "&nbsp;"}</div>` : ""}</td></tr>`);
		}
		pendingDel = [];
		pendingAdd = [];
	};
	let lastWasContext = false;
	ops.forEach((op, idx) => {
		if (op[0] === "=") {
			flush();
			// show up to 2 lines of context around changes
			const near = ops.slice(Math.max(0, idx - 2), idx + 3).some(o => o[0] !== "=");
			if (near) {
				if (!lastWasContext) rows.push(`<tr><td colspan="2" class="diff-lineno">Line ${lineA}:</td><td colspan="2" class="diff-lineno">Line ${lineB}:</td></tr>`);
				rows.push(`<tr><td class="diff-marker"></td><td class="diff-context"><div>${esc(op[1]) || "&nbsp;"}</div></td><td class="diff-marker"></td><td class="diff-context"><div>${esc(op[1]) || "&nbsp;"}</div></td></tr>`);
				lastWasContext = true;
			} else lastWasContext = false;
			lineA++;
			lineB++;
		} else if (op[0] === "-") {
			if (!lastWasContext && !pendingDel.length && !pendingAdd.length) rows.push(`<tr><td colspan="2" class="diff-lineno">Line ${lineA}:</td><td colspan="2" class="diff-lineno">Line ${lineB}:</td></tr>`);
			lastWasContext = true;
			pendingDel.push(op[1]);
			lineA++;
		} else {
			if (!lastWasContext && !pendingDel.length && !pendingAdd.length) rows.push(`<tr><td colspan="2" class="diff-lineno">Line ${lineA}:</td><td colspan="2" class="diff-lineno">Line ${lineB}:</td></tr>`);
			lastWasContext = true;
			pendingAdd.push(op[1]);
			lineB++;
		}
	});
	flush();
	return `<table class="diff"><colgroup><col class="diff-marker"><col class="diff-content"><col class="diff-marker"><col class="diff-content"></colgroup>` +
		`<tr><th colspan="2">${oldLabel}</th><th colspan="2">${newLabel}</th></tr>${rows.join("")}</table>`;
}

module.exports = {diffTable};
