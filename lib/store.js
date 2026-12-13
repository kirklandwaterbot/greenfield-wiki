// Where wiki pages live.
//  - GitHubStore: the wiki's GitHub repo (needs GITHUB_TOKEN). Always serves the newest commit,
//    so a saved edit is visible on the very next page load. Saving = a commit (that's the page history).
//  - LocalStore: a folder on disk (used for local testing, or read-only when no token is set).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const API = "https://api.github.com";
const HEAD_TTL_MS = 2000;

class GitHubStore {
	constructor({repo, branch, token}) {
		this.repo = repo;
		this.branch = branch;
		this.token = token;
		this.canWrite = true;
		this.snapshot = null; // {sha, files: Map<rel, Buffer>}
		this.headCheckedAt = 0;
	}

	async api(urlPath, options = {}) {
		const res = await fetch(API + urlPath, {
			...options,
			headers: {
				"Authorization": `Bearer ${this.token}`,
				"Accept": "application/vnd.github+json",
				"X-GitHub-Api-Version": "2022-11-28",
				"User-Agent": "greenfield-wiki",
				...(options.headers || {}),
			},
		});
		return res;
	}

	async headSha() {
		const res = await this.api(`/repos/${this.repo}/commits/${encodeURIComponent(this.branch)}`, {headers: {Accept: "application/vnd.github.sha"}});
		if (!res.ok) throw new Error(`GitHub: couldn't read ${this.branch} (${res.status})`);
		return (await res.text()).trim();
	}

	/** All files of the newest commit (cached; re-checked every couple of seconds, or immediately when fresh=true). */
	async getSnapshot(fresh = false) {
		const now = Date.now();
		if (this.snapshot && !fresh && now - this.headCheckedAt < HEAD_TTL_MS) return this.snapshot;
		const sha = await this.headSha();
		this.headCheckedAt = now;
		if (this.snapshot && this.snapshot.sha === sha) return this.snapshot;
		const res = await this.api(`/repos/${this.repo}/tarball/${sha}`);
		if (!res.ok) throw new Error(`GitHub: couldn't download pages (${res.status})`);
		const files = untar(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())));
		this.snapshot = {sha, files};
		return this.snapshot;
	}

	/** Current text + blob sha of one file (for edit-conflict detection). */
	async getFile(rel, ref) {
		const res = await this.api(`/repos/${this.repo}/contents/${encodePath(rel)}?ref=${encodeURIComponent(ref || this.branch)}`);
		if (res.status === 404) return null;
		if (!res.ok) throw new Error(`GitHub: couldn't read ${rel} (${res.status})`);
		const json = await res.json();
		return {text: Buffer.from(json.content || "", "base64").toString("utf8"), sha: json.sha};
	}

	/** Write a file as one commit. Returns {ok, conflict, commitSha}. */
	async putFile(rel, content, message, baseSha) {
		const body = {message, content: Buffer.isBuffer(content) ? content.toString("base64") : Buffer.from(content, "utf8").toString("base64"), branch: this.branch};
		if (baseSha) body.sha = baseSha;
		const res = await this.api(`/repos/${this.repo}/contents/${encodePath(rel)}`, {method: "PUT", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
		if (res.status === 409 || res.status === 422) {
			const text = await res.text();
			if (res.status === 409 || /sha/i.test(text)) return {ok: false, conflict: true};
			throw new Error(`GitHub: save failed (${res.status}): ${text.slice(0, 200)}`);
		}
		if (!res.ok) throw new Error(`GitHub: save failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
		const json = await res.json();
		this.headCheckedAt = 0; // next read picks up the new commit
		return {ok: true, commitSha: json.commit && json.commit.sha, fileSha: json.content && json.content.sha};
	}

	/** Commits touching a file (or all commits when rel is null). */
	async history(rel, limit = 50) {
		const q = `per_page=${limit}&sha=${encodeURIComponent(this.branch)}${rel ? `&path=${encodeURIComponent(rel)}` : ""}`;
		const res = await this.api(`/repos/${this.repo}/commits?${q}`);
		if (!res.ok) throw new Error(`GitHub: couldn't read history (${res.status})`);
		return (await res.json()).map(c => ({
			sha: c.sha,
			date: c.commit.author ? c.commit.author.date : c.commit.committer.date,
			author: (c.author && c.author.login) || (c.commit.author && c.commit.author.name) || "unknown",
			message: c.commit.message,
		}));
	}
}

class LocalStore {
	constructor({dir, canWrite}) {
		this.dir = dir;
		this.canWrite = !!canWrite;
		this.log = []; // in-memory history for local testing
	}

	async getSnapshot() {
		const files = new Map();
		const walk = d => {
			for (const e of fs.readdirSync(d, {withFileTypes: true})) {
				const p = path.join(d, e.name);
				if (e.isDirectory()) walk(p);
				else files.set(path.relative(this.dir, p).split(path.sep).join("/"), fs.readFileSync(p));
			}
		};
		if (fs.existsSync(path.join(this.dir, "pages"))) walk(path.join(this.dir, "pages"));
		return {sha: "local", files};
	}

	async getFile(rel, ref) {
		if (ref && ref !== "local") {
			const entry = this.log.find(c => c.sha === ref);
			if (!entry) return null;
			return entry.files[rel] !== undefined ? {text: entry.files[rel], sha: ref} : null;
		}
		const p = path.join(this.dir, rel);
		if (!fs.existsSync(p)) return null;
		const text = fs.readFileSync(p, "utf8");
		return {text, sha: require("node:crypto").createHash("sha1").update(text).digest("hex")};
	}

	async putFile(rel, content, message, baseSha) {
		if (!this.canWrite) throw new Error("This wiki is read-only (no GitHub token set).");
		const current = await this.getFile(rel);
		if (current && baseSha && current.sha !== baseSha) return {ok: false, conflict: true};
		const p = path.join(this.dir, rel);
		fs.mkdirSync(path.dirname(p), {recursive: true});
		fs.writeFileSync(p, content);
		const sha = require("node:crypto").randomBytes(20).toString("hex");
		const prevFiles = this.log.length ? this.log[0].files : {};
		this.log.unshift({sha, date: new Date().toISOString(), author: "local", message, rel, files: {...prevFiles, [rel]: Buffer.isBuffer(content) ? "" : content}});
		return {ok: true, commitSha: sha};
	}

	async history(rel, limit = 50) {
		return this.log.filter(c => !rel || c.rel === rel).slice(0, limit).map(({sha, date, author, message}) => ({sha, date, author, message}));
	}
}

function encodePath(rel) {
	return rel.split("/").map(encodeURIComponent).join("/");
}

/** Minimal tar reader (GitHub tarballs): returns Map<"pages/...", Buffer> without the top folder. */
function untar(buf) {
	const files = new Map();
	let offset = 0;
	let longName = null;
	while (offset + 512 <= buf.length) {
		const header = buf.subarray(offset, offset + 512);
		if (header.every(b => b === 0)) break;
		const str = (start, len) => header.subarray(start, start + len).toString("utf8").replace(/\0.*$/s, "");
		let name = str(0, 100);
		const size = parseInt(str(124, 12).trim() || "0", 8);
		const type = String.fromCharCode(header[156]);
		const prefix = str(345, 155);
		if (prefix) name = prefix + "/" + name;
		const dataStart = offset + 512;
		const data = buf.subarray(dataStart, dataStart + size);
		if (type === "x") {
			const m = data.toString("utf8").match(/\d+ path=([^\n]+)\n/);
			if (m) longName = m[1];
		} else if (type === "L") {
			longName = data.toString("utf8").replace(/\0.*$/s, "");
		} else if (type === "g") {
			// global header (commit id) - ignore
		} else {
			if (longName) {
				name = longName;
				longName = null;
			}
			if (type === "0" || type === "\0") {
				const rel = name.split("/").slice(1).join("/");
				if (rel.startsWith("pages/")) files.set(rel, Buffer.from(data));
			}
		}
		offset = dataStart + Math.ceil(size / 512) * 512;
	}
	return files;
}

module.exports = {GitHubStore, LocalStore, untar};
