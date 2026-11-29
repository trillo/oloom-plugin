#!/usr/bin/env node
// collect_doc_images.mjs - find the images a markdown file embeds and describe them for
// prepareDocumentAttachments. Node 18+, zero dependencies (node:* only).
//
// Usage:  node collect_doc_images.mjs <markdown-file>
//
// Prints JSON: {
//   "files":   [ { path, localPath, sha256, size, contentType, width?, height? } ],  // ready to upload
//   "missing": [ path, ... ],         // relative links whose file was not found
//   "skipped": [ { path, reason } ]   // links not handled (remote, data:, unsupported type)
// }
//
// `path` is the link target exactly as written in the markdown (pass it through to
// prepareDocumentAttachments and saveDocument). `localPath` is the resolved file to PUT.
// width/height are best-effort (omitted when they can't be read without extra libraries).
import { createHash } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize, extname } from "node:path";

const IMG = /!\[[^\]]*\]\(\s*<?([^)\s>]+)[^)]*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
const CT = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };

function norm(p) {
  let s = (p || "").trim().replace(/\\/g, "/");
  if (!s || s.includes("://") || /^(\/\/|\/|data:|mailto:|#)/.test(s)) return "";
  while (s.startsWith("./")) s = s.slice(2);
  return s.split("/").some((seg) => seg === "" || seg === "." || seg === "..") ? "" : s;
}

function dims(buf, ct) {
  try {
    if (ct === "image/png" && buf.length >= 24
        && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    }
    if (ct === "image/gif" && buf.length >= 10 && buf.toString("ascii", 0, 4) === "GIF8") {
      return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    }
    if (ct === "image/jpeg" && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)]; // [width, height]
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (ct === "image/svg+xml") {
      const head = buf.subarray(0, 2048).toString("utf-8");
      const mw = head.match(/\bwidth\s*=\s*["']?\s*(\d+(?:\.\d+)?)/);
      const mh = head.match(/\bheight\s*=\s*["']?\s*(\d+(?:\.\d+)?)/);
      if (mw && mh) return [Math.round(+mw[1]), Math.round(+mh[1])];
      const vb = head.match(/viewBox\s*=\s*["']\s*[\d.]+\s+[\d.]+\s+([\d.]+)\s+([\d.]+)/);
      if (vb) return [Math.round(+vb[1]), Math.round(+vb[2])];
    }
  } catch { /* dims are optional */ }
  return null;
}

function main() {
  if (process.argv.length !== 3) {
    console.log(JSON.stringify({ error: "usage: collect_doc_images.mjs <markdown-file>" }));
    process.exit(2);
  }
  const mdPath = process.argv[2];
  const base = dirname(mdPath);
  const text = readFileSync(mdPath, "utf-8");

  const files = [], missing = [], skipped = [], seen = new Set();
  for (const m of text.matchAll(IMG)) {
    const raw = m[1] || m[2];
    const path = norm(raw);
    if (!path) {
      if (raw && !seen.has(raw)) { skipped.push({ path: raw, reason: "remote, data:, or non-relative link" }); seen.add(raw); }
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const ct = CT[extname(path).toLowerCase()];
    if (!ct) { skipped.push({ path, reason: "unsupported image type" }); continue; }
    const local = normalize(join(base, path));
    if (!existsSync(local) || !statSync(local).isFile()) { missing.push(path); continue; }
    const buf = readFileSync(local);
    const rec = { path, localPath: local, sha256: createHash("sha256").update(buf).digest("hex"),
                  size: buf.length, contentType: ct };
    const wh = dims(buf, ct);
    if (wh) { rec.width = wh[0]; rec.height = wh[1]; }
    files.push(rec);
  }
  console.log(JSON.stringify({ files, missing, skipped }, null, 2));
}

main();
