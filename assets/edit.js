// Greenfield Wiki editor, login and upload forms
(function () {
	const post = (data) => fetch("/api/wiki", {method: "POST", headers: {"Content-Type": "application/json"}, credentials: "same-origin", body: JSON.stringify(data)})
		.then(async r => ({status: r.status, json: await r.json().catch(() => ({error: "Unexpected server response"}))}));

	// ---------------- editor ----------------
	const form = document.getElementById("editform");
	if (form) {
		const box = document.getElementById("wpTextbox1");
		const summary = document.getElementById("wpSummary");
		const minor = document.getElementById("wpMinoredit");
		const preview = document.getElementById("wikiPreview");
		const original = box.value;
		let saving = false;

		// toolbar: wrap selection, prefix lines, or insert text
		form.querySelectorAll(".toolbar button").forEach(btn => btn.addEventListener("click", () => {
			const start = box.selectionStart, end = box.selectionEnd, sel = box.value.slice(start, end);
			let insert, caretStart, caretEnd;
			if (btn.dataset.wrap) {
				const [pre, post, sample] = btn.dataset.wrap.split("|");
				const inner = sel || sample;
				insert = pre + inner + post;
				caretStart = start + pre.length;
				caretEnd = caretStart + inner.length;
			} else if (btn.dataset.line) {
				const [prefix, sample] = btn.dataset.line.split("|");
				const lineStart = box.value.lastIndexOf("\n", start - 1) + 1;
				const text = sel || sample;
				const before = box.value.slice(lineStart, start);
				insert = (before.trim() ? "\n" : "") + text.split("\n").map(l => prefix + l).join("\n");
				caretStart = start + insert.length - text.length;
				caretEnd = start + insert.length;
			} else {
				insert = btn.dataset.insert.replace(/\\n/g, "\n");
				caretStart = caretEnd = start + insert.length;
			}
			box.setRangeText(insert, start, end, "end");
			box.focus();
			box.setSelectionRange(caretStart, caretEnd);
		}));

		const payload = (op) => ({op, title: form.dataset.title, section: form.dataset.section, baseSha: form.dataset.basesha, text: box.value, summary: summary.value, minor: minor.checked});
		const showError = msg => {
			preview.innerHTML = `<div class="mw-warning"><p>${msg.replace(/</g, "&lt;")}</p></div>`;
			preview.scrollIntoView({behavior: "smooth"});
		};

		document.getElementById("wpPreview").addEventListener("click", async () => {
			preview.innerHTML = "<p><i>Loading preview…</i></p>";
			const {json} = await post(payload("preview"));
			if (json.error) return showError(json.error);
			preview.innerHTML = json.html;
			preview.scrollIntoView({behavior: "smooth"});
		});
		const diffBtn = document.getElementById("wpDiff");
		if (diffBtn) diffBtn.addEventListener("click", async () => {
			preview.innerHTML = "<p><i>Loading changes…</i></p>";
			const {json} = await post(payload("changes"));
			if (json.error) return showError(json.error);
			preview.innerHTML = `<div class="previewnote"><h2>Changes</h2></div>${json.html}`;
			preview.scrollIntoView({behavior: "smooth"});
		});
		form.addEventListener("submit", async e => {
			e.preventDefault();
			if (saving) return;
			saving = true;
			const save = document.getElementById("wpSave");
			save.disabled = true;
			save.textContent = "Saving…";
			const {json} = await post(payload("save"));
			if (json.ok) {
				window.onbeforeunload = null;
				location.href = json.url;
				return;
			}
			saving = false;
			save.disabled = false;
			save.textContent = form.dataset.created === "1" ? "Save page" : "Save changes";
			showError(json.error || "Saving failed.");
		});
		window.onbeforeunload = () => (!saving && box.value !== original ? "You have unsaved changes." : undefined);
		box.addEventListener("keydown", e => {
			if ((e.ctrlKey || e.metaKey) && e.key === "s") {
				e.preventDefault();
				form.requestSubmit();
			}
		});
	}

	// ---------------- login ----------------
	const login = document.getElementById("loginform");
	if (login) login.addEventListener("submit", async e => {
		e.preventDefault();
		const {json} = await post({op: "login", password: document.getElementById("wpPassword").value});
		if (!json.ok) {
			document.getElementById("loginError").textContent = json.error || "Login failed.";
			return;
		}
		const to = login.dataset.returnto;
		location.href = to ? "/wiki/" + to + (login.dataset.returnaction ? "?action=" + login.dataset.returnaction : "") : "/";
	});

	// ---------------- upload ----------------
	const upload = document.getElementById("uploadform");
	if (upload) {
		const file = document.getElementById("wpUploadFile");
		const dest = document.getElementById("wpDestFile");
		file.addEventListener("change", () => {
			if (file.files[0] && !dest.value) dest.value = file.files[0].name.replace(/\s+/g, "_");
		});
		upload.addEventListener("submit", async e => {
			e.preventDefault();
			const out = document.getElementById("uploadResult");
			const f = file.files[0];
			if (!f) return (out.textContent = "Choose a file first.");
			if (f.size > 3 * 1024 * 1024) return (out.textContent = "The file must be smaller than 3 MB.");
			out.textContent = "Uploading…";
			const data = await new Promise(resolve => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result).split(",")[1]);
				reader.readAsDataURL(f);
			});
			const {json} = await post({op: "upload", name: dest.value || f.name, data, summary: document.getElementById("wpUploadDescription").value});
			if (!json.ok) return (out.textContent = json.error || "Upload failed.");
			out.innerHTML = `Uploaded! Use it on a page with <code>![caption](${json.url})</code><br><img src="${json.url}" style="max-width:300px;margin-top:8px;border:1px solid #c8ccd1">`;
		});
	}
})();
