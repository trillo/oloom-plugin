// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// logs.mjs - mechanical extraction of log calls and swallowed errors (no AI), for the logging facts of
// an Oloom code inventory scan. Node 18+, zero dependencies.
//
// For one file it finds:
//   - log calls: the line, how the call logs (`logger` for a framework logger, `wrapper` for a class the
//     codebase wraps a logger in, `audit` for an audit helper), the level, the receiver and method, the
//     message template (the string literal; parts joined with {} when the message is concatenated or
//     interpolated), the other arguments as expressions, and whether the call sits in an error handler;
//   - swallowed errors: error handlers (catch, except, Go `if err != nil`) with no log call and no
//     rethrow, with whether the body is empty and whether it returns.
// Wrappers and audit helpers come from the knowledge base's logging setup (structure pass), and extra logger
// receivers from its logging lanes (the objects a lane names); without them the usual logger names are recognized,
// including a logger field named for its purpose (auditLog, _securityLogger, AUDIT_LOG).
//
// The model judges what this can't: whether a message matches its code path, whether a level fits,
// whether an argument is sensitive, which audit event a call records.

export const LOGS_VERSION = "logs@0.2";

const LEVELS = {
  trace: "trace", finest: "trace", finer: "trace", debug: "debug", fine: "debug", verbose: "debug",
  info: "info", notice: "info", log: "info", print: "info", printf: "info", println: "info", config: "info",
  warn: "warn", warning: "warn", warnf: "warn", warnw: "warn",
  error: "error", errorf: "error", errorw: "error", severe: "error", exception: "error",
  critical: "error", fatal: "error", fatalf: "error", fatalln: "error", panic: "error", panicf: "error",
  infof: "info", infow: "info", debugf: "debug", debugw: "debug",
};

// Usual logger receivers per language (the last segment of the receiver, or the whole of it).
const RECEIVERS = {
  java: /^(?:log|logger|LOG|LOGGER|_log|_logger|LOGGER_|slf4jLogger|logback)$/,
  python: /^(?:log|logger|_log|_logger|LOG|LOGGER|logging|self\.log|self\.logger|self\._logger|cls\.logger|app\.logger|current_app\.logger)$/,
  javascript: /^(?:log|logger|console|this\.log|this\.logger|req\.log|request\.log|fastify\.log)$/,
  go: /^(?:log|logger|slog|l|zlog|zerolog\.Ctx\(\w+\)|zap\.L\(\)|zap\.S\(\)|s\.logger|h\.logger)$/,
};
RECEIVERS.typescript = RECEIVERS.javascript;
// A logger named for its purpose, in Java and Python: a word ending in Log or Logger at a word boundary
// (auditLog, _securityLogger, AUDIT_LOG, audit_logger). "catalog" or "dialog" don't match.
const NAMED_LOGGER = /^_?(?:[a-z][a-zA-Z0-9]*(?:Log|Logger)|[A-Z][A-Z0-9_]*_(?:LOG|LOGGER)|[a-z][a-z0-9_]*_(?:log|logger))$/;
// A level given as an argument: Level.WARNING, logging.ERROR, WARN_INT, LocationAwareLogger.WARN_INT, Level.SEVERE.
const LEVEL_ARG = /^(?:[A-Za-z_][\w]*\.)*(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|CRITICAL|SEVERE|FATAL)(?:_INT|_LEVEL)?$/;

const CALL = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\(\w*\))?(?:\s*\.\s*[A-Za-z_$][\w$]*(?:\(\w*\))?)*)\s*\.\s*([A-Za-z]+)\s*\(/g;

function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

// Offsets inside comments or string literals, so calls there are skipped. Rough but cheap: line and
// block comments, '...', "...", `...`, and Python triple-quoted strings.
function maskOf(text, lang) {
  const mask = new Uint8Array(text.length);
  const py = lang === "python";
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (py && c === "#") { while (i < text.length && text[i] !== "\n") mask[i++] = 1; continue; }
    if (!py && c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") mask[i++] = 1; continue; }
    if (!py && c === "/" && n === "*") {
      mask[i] = mask[i + 1] = 1; i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) mask[i++] = 1;
      mask[i] = mask[i + 1] = 1; i++; continue;
    }
    if (py && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const q = text.slice(i, i + 3); mask[i] = mask[i + 1] = mask[i + 2] = 1; i += 3;
      while (i < text.length && !text.startsWith(q, i)) mask[i++] = 1;
      mask[i] = mask[i + 1] = mask[i + 2] = 1; i += 2; continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = c; mask[i++] = 1;
      while (i < text.length && text[i] !== q && !(text[i] === "\n" && q !== "`")) { if (text[i] === "\\") mask[i++] = 1; mask[i++] = 1; }
      mask[i] = 1; continue;
    }
  }
  return mask;
}

// The argument list of a call whose "(" is at `open`: top-level arguments as text, and the offset of ")".
function callArgs(text, open) {
  const args = [];
  let depth = 0, cur = "", i = open + 1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c; let j = i + 1;
      if ((c === '"' || c === "'") && text.startsWith(c.repeat(3), i)) {
        const end = text.indexOf(c.repeat(3), i + 3); j = end < 0 ? text.length : end + 3;
      } else {
        while (j < text.length && text[j] !== q) { if (text[j] === "\\") j++; j++; }
        j++;
      }
      cur += text.slice(i, j); i = j - 1; continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) { if (cur.trim()) args.push(cur.trim()); return { args, close: i }; }
      depth--;
    } else if (c === "," && depth === 0) { args.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  return { args, close: text.length };
}

const STR = /^(?:[fFrRbBuU]{0,2})("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)$/;

// The message: { template, form } where form is literal | concatenated | interpolated | expression.
export function messageOf(arg) {
  if (!arg) return { template: null, form: "none" };
  const a = arg.trim();
  const m = a.match(STR);
  if (m) {
    const body = m[1].replace(/^("""|'''|["'`])|("""|'''|["'`])$/g, "");
    if (/^[fF]/.test(a) || (a.startsWith("`") && /\$\{/.test(body))) {
      const exprs = [...body.matchAll(/\$?\{([^}]*)\}/g)].map((x) => x[1].replace(/[!:][^}]*$/, "").trim()).filter(Boolean);
      return { template: body.replace(/\$?\{[^}]*\}/g, "{}"), form: "interpolated", exprs };
    }
    return { template: body, form: "literal" };
  }
  if (/\+/.test(a) && /["'`]/.test(a)) {
    const parts = [], exprs = [];
    const re = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
    let last = 0, mm;
    const between = (x) => { const e = x.replace(/^\s*\+\s*|\s*\+\s*$/g, "").trim(); if (e) { parts.push("{}"); exprs.push(e); } };
    while ((mm = re.exec(a))) {
      if (mm.index > last) between(a.slice(last, mm.index));
      parts.push(mm[0].slice(1, -1));
      last = mm.index + mm[0].length;
    }
    between(a.slice(last));
    return { template: parts.join(""), form: "concatenated", exprs };
  }
  if (/^(String\.format|format|fmt\.Sprintf)\s*\(/.test(a)) {
    const inner = a.slice(a.indexOf("(") + 1).trim();
    const first = callArgs("(" + inner, 0).args[0] || "";
    const t = messageOf(first);
    return { template: t.template, form: "formatted" };
  }
  return { template: null, form: "expression" };
}

function receiverKind(receiver, method, lang, wrappers, auditHelpers, receivers = []) {
  const r = receiver.replace(/\s+/g, "");
  const last = r.split(".").pop();
  const hit = (list) => list.some((w) => w === r || w === last || r.endsWith("." + w));
  if (hit(auditHelpers)) return "audit";
  if (hit(wrappers)) return LEVELS[method.toLowerCase()] ? "wrapper" : null;
  if (!LEVELS[method.toLowerCase()]) return null;
  if (hit(receivers)) return "logger";
  if ((lang === "java" || lang === "python") && NAMED_LOGGER.test(last)) return "logger";
  const re = RECEIVERS[lang];
  if (!re) return null;
  if (lang === "javascript" || lang === "typescript") {
    if (!(re.test(r) || re.test(last))) return null;
  } else if (!(re.test(r) || re.test(last))) return null;
  if (lang === "go" && r === "log" && !/^(Print|Printf|Println|Fatal|Fatalf|Fatalln|Panic|Panicf)$/.test(method)) return null;
  return "logger";
}

// Error-handler blocks: [{ start, end, line, kind }] as offsets (start at the handler keyword).
function handlers(text, lang, lines, ln) {
  const out = [];
  if (lang === "python") {
    let off = 0;
    const starts = lines.map((l) => { const s = off; off += l.length + 1; return s; });
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*except\b.*:\s*(#.*)?$/.test(lines[i]) && !/^\s*except\b.*:\s*\S/.test(lines[i])) continue;
      const ind = (lines[i].match(/^\s*/) || [""])[0].length;
      const inline = lines[i].replace(/#.*$/, "").split(":").slice(1).join(":").trim();
      let end = i;
      if (!inline) {
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].trim()) continue;
          if ((lines[j].match(/^\s*/) || [""])[0].length <= ind) break;
          end = j;
        }
      }
      const bodyStart = inline ? starts[i] + lines[i].indexOf(":") + 1 : (starts[i + 1] ?? text.length);
      out.push({ start: starts[i], bodyStart, end: (starts[end] ?? 0) + lines[end].length, line: i + 1, kind: "except" });
    }
    return out;
  }
  const re = lang === "go" ? /\bif\s+err\s*!=\s*nil\s*\{/g : /\bcatch\s*(\([^)]*\))?\s*\{/g;
  const mask = maskOf(text, lang);
  let m;
  while ((m = re.exec(text))) {
    if (mask[m.index]) continue;
    const open = m.index + m[0].length - 1;
    let depth = 0, i = open;
    for (; i < text.length; i++) {
      if (mask[i]) continue;
      if (text[i] === "{") depth++;
      else if (text[i] === "}") { depth--; if (depth === 0) break; }
    }
    out.push({ start: m.index, bodyStart: open + 1, end: i, line: ln(m.index), kind: lang === "go" ? "if-err" : "catch" });
  }
  return out;
}

const RETHROW = { python: /\braise\b/, go: /\breturn\b[^\n]*\berr\b|\bpanic\(|\bt\.Fatal|\bos\.Exit\(/ };
const DEFAULT_RETHROW = /\bthrow\b|\breject\(|\bnext\(\s*\w+\s*\)|\bcallback\(\s*\w+\s*\)|\bcb\(\s*\w+\s*\)/;

export function extractLogs(lang, text, { wrappers = [], auditHelpers = [], receivers = [], maxTemplate = 200, maxArg = 80 } = {}) {
  if (!RECEIVERS[lang] && !wrappers.length && !auditHelpers.length && !receivers.length) return { logs: [], swallowed: [] };
  const lines = text.split("\n");
  const ln = lineIndex(text);
  const mask = maskOf(text, lang);
  const hs = handlers(text, lang, lines, ln);
  const logs = [];
  CALL.lastIndex = 0;
  let m;
  while ((m = CALL.exec(text))) {
    // A match that starts in a comment or string, or isn't a logger, may still hide a call further on
    // ("... safety net.\n LogApi.warn(" matches from "net"): retry from the next character.
    if (mask[m.index]) { CALL.lastIndex = m.index + 1; continue; }
    const receiver = m[1], method = m[2];
    const via = receiverKind(receiver, method, lang, wrappers, auditHelpers, receivers);
    if (!via) { CALL.lastIndex = m.index + 1; continue; }
    const open = m.index + m[0].length - 1;
    const { args, close } = callArgs(text, open);
    let level = LEVELS[method.toLowerCase()] || (via === "audit" ? "audit" : "info");
    let rest = args;
    // log(level, message, ...): the level may be any argument before the message (log(null, cls, WARN_INT, msg)).
    if (method.toLowerCase() === "log" && via !== "audit") {
      const at = args.findIndex((a) => LEVEL_ARG.test(String(a || "").replace(/\s+/g, "")));
      if (at >= 0 && at < 4) {
        const name = String(args[at]).replace(/\s+/g, "").match(LEVEL_ARG)[1].toLowerCase();
        level = LEVELS[name] || (name === "fatal" ? "error" : level);
        rest = args.slice(at + 1);
      }
    }
    // An audit helper's arguments are the record's fields (actor, action, target, outcome), not a message.
    if (via === "audit") level = "audit";
    const msg = via === "audit" ? { template: null, form: "audit", exprs: [] } : messageOf(rest[0]);
    const inH = hs.find((h) => m.index > h.bodyStart && m.index < h.end);
    logs.push({
      line: ln(m.index), via, level, receiver: receiver.replace(/\s+/g, ""), method,
      template: msg.template == null ? null : msg.template.slice(0, maxTemplate), form: msg.form,
      args: [...(msg.exprs || []), ...rest.slice(msg.form === "none" || msg.form === "audit" ? 0 : 1)].slice(0, 8)
        .map((a) => a.replace(/\s+/g, " ").slice(0, maxArg)),
      inHandler: !!inH, endLine: ln(close), offset: m.index,
    });
    CALL.lastIndex = Math.max(CALL.lastIndex, open + 1);
  }
  const swallowed = [];
  const rethrow = RETHROW[lang] || DEFAULT_RETHROW;
  for (const h of hs) {
    const body = text.slice(h.bodyStart, h.end);
    if (logs.some((l) => l.offset > h.bodyStart && l.offset < h.end)) continue;
    const code = body.split("\n").filter((l) => !/^\s*(\/\/|#|\*)/.test(l)).join("\n");
    if (rethrow.test(code)) continue;
    const trimmed = code.replace(/\bpass\b/g, "").trim();
    swallowed.push({ line: h.line, kind: h.kind, empty: !trimmed, returns: /\breturn\b/.test(code) });
  }
  for (const l of logs) delete l.offset;
  return { logs, swallowed };
}
