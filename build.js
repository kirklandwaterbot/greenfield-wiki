// Transitica Wiki: pages are rendered live by api/wiki.js; the build only publishes the static assets.
"use strict";
const fs = require("fs");
const path = require("path");
const out = path.join(__dirname, "dist");
fs.rmSync(out, {recursive: true, force: true});
fs.mkdirSync(out, {recursive: true});
fs.cpSync(path.join(__dirname, "assets"), path.join(out, "assets"), {recursive: true});
console.log("Copied assets to dist/ (pages are rendered live by api/wiki.js)");
