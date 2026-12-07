// Tests for skills/code-knowledge/scripts/logs.mjs (log calls and swallowed errors).
// Run: node --test tests/*.test.mjs   (Node 18+, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractLogs, messageOf } from "../skills/code-knowledge/scripts/logs.mjs";

const JAVA = `package acme;
class OrderService {
  private static final Logger log = LoggerFactory.getLogger(OrderService.class);
  void save(Order o) {
    log.info("Saving order {} for {}", o.getId(), o.getCustomer());
    try {
      repo.save(o);
    } catch (DataException e) {
      AppLog.error("Order save failed: " + o.getId() + " token=" + session.getToken(), e);
      throw e;
    } catch (Exception e) {
    }
    // AppLog.info("commented out " + o);
    String s = "log.info(not a call)";
    AppLog
        .warn("multi line " + o.getId());
    Audit.info("order.saved", o.getId(), user);
  }
  int parse(String v) {
    try { return Integer.parseInt(v); } catch (NumberFormatException e) { return 0; }
  }
}
`;

test("java: framework logger, wrapper and audit helper; templates and arguments", () => {
  const { logs } = extractLogs("java", JAVA, { wrappers: ["AppLog"], auditHelpers: ["Audit"] });
  assert.deepEqual(logs.map((l) => [l.line, l.via, l.level]), [
    [5, "logger", "info"], [9, "wrapper", "error"], [15, "wrapper", "warn"], [17, "audit", "audit"]]);
  const [info, err, multi, audit] = logs;
  assert.equal(info.template, "Saving order {} for {}");
  assert.equal(info.form, "literal");
  assert.deepEqual(info.args, ["o.getId()", "o.getCustomer()"]);
  assert.equal(err.form, "concatenated");
  assert.equal(err.template, "Order save failed: {} token={}");
  assert.deepEqual(err.args, ["o.getId()", "session.getToken()", "e"]);
  assert.ok(err.inHandler && !info.inHandler);
  assert.equal(multi.template, "multi line {}");
  assert.equal(audit.template, null);
  assert.deepEqual(audit.args, ['"order.saved"', "o.getId()", "user"]);
});

test("java: swallowed errors are handlers with no log and no rethrow", () => {
  const { swallowed } = extractLogs("java", JAVA, { wrappers: ["AppLog"] });
  assert.deepEqual(swallowed.map((s) => [s.line, s.empty, s.returns]), [[11, true, false], [20, false, true]]);
});

test("without wrappers, a wrapper's calls are not log calls", () => {
  const { logs } = extractLogs("java", JAVA);
  assert.deepEqual(logs.map((l) => l.line), [5]);
});

test("python: f-strings, % templates, exception, except blocks, ctx.audit", () => {
  const src = `import logging
logger = logging.getLogger(__name__)

def charge(user, amount):
    logger.info("charging %s for %d", user.id, amount)
    try:
        pay(user, amount)
    except PaymentError as e:
        logger.exception(f"payment failed for {user.email}: {e!r}")
        raise
    except KeyError:
        pass
    try:
        notify(user)
    except Exception:
        return None
    ctx.audit.log(action="charge", resource_type="Payment", resource_id=user.id)
`;
  const { logs, swallowed } = extractLogs("python", src, { auditHelpers: ["ctx.audit"] });
  assert.deepEqual(logs.map((l) => [l.line, l.via, l.level, l.form]), [
    [5, "logger", "info", "literal"], [9, "logger", "error", "interpolated"], [17, "audit", "audit", "audit"]]);
  assert.equal(logs[1].template, "payment failed for {}: {}");
  assert.deepEqual(logs[1].args, ["user.email", "e"]);
  assert.ok(logs[1].inHandler);
  assert.deepEqual(swallowed.map((s) => [s.line, s.empty, s.returns]), [[11, true, false], [15, false, true]]);
});

test("javascript and go", () => {
  const js = "try { run(); } catch (err) { console.error(`run failed ${err.message}`); }\nlogger.warn('slow', { ms });\n";
  const j = extractLogs("javascript", js);
  assert.deepEqual(j.logs.map((l) => [l.level, l.form, l.inHandler]), [["error", "interpolated", true], ["warn", "literal", false]]);
  const go = 'func f() error {\n  if err != nil {\n    log.Printf("open failed: %v", err)\n  }\n  if err != nil {\n    x = 1\n  }\n  slog.Info("started", "port", port)\n  return nil\n}\n';
  const g = extractLogs("go", go);
  assert.deepEqual(g.logs.map((l) => [l.line, l.level]), [[3, "info"], [8, "info"]]);
  assert.deepEqual(g.swallowed.map((s) => s.line), [5]);
});

test("messageOf: literal, concatenated, formatted, expression", () => {
  assert.deepEqual(messageOf('"a {} b"'), { template: "a {} b", form: "literal" });
  assert.equal(messageOf('"x=" + x').template, "x={}");
  assert.equal(messageOf('String.format("%s failed", id)').form, "formatted");
  assert.equal(messageOf("msg").form, "expression");
});

test("plan_batches: batch files carry each file's log calls and swallowed errors", async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "logs-plan-"));
  const log = { line: 5, via: "logger", level: "info", template: "x {}", form: "literal", args: ["id"], symbol: "A.save" };
  writeFileSync(join(dir, "m.json"), JSON.stringify({ repo: { headCommit: "abc" }, checkRules: [], files: [
    { path: "src/A.java", contentHash: "h1", language: "java", sizeBytes: 10, lineCount: 9, logs: [log],
      swallowed: [{ line: 7, kind: "catch", empty: true, returns: false, symbol: "A.save" }] },
    { path: "src/B.java", contentHash: "h2", language: "java", sizeBytes: 10, lineCount: 3 }] }));
  writeFileSync(join(dir, "s.json"), JSON.stringify({ scanId: 1, toScan: ["src/A.java", "src/B.java"] }));
  const script = new URL("../skills/code-knowledge/scripts/plan_batches.mjs", import.meta.url).pathname;
  execFileSync(process.execPath, [script, "plan", join(dir, "m.json"), join(dir, "s.json"), "--out-dir", join(dir, "b")]);
  const files = JSON.parse(readFileSync(join(dir, "b", "batch-001.json"), "utf-8")).files;
  const a = files.find((f) => f.path === "src/A.java"), b = files.find((f) => f.path === "src/B.java");
  assert.deepEqual(a.logs, [log]);
  assert.equal(a.swallowed[0].line, 7);
  assert.deepEqual([b.logs, b.swallowed], [[], []]);
});

test("plan_batches logs: only files with log calls or swallowed errors, tests left out", async () => {
  const { planLogs } = await import("../skills/code-knowledge/scripts/plan_batches.mjs");
  const m = { files: [
    { path: "src/b/B.java", sizeBytes: 10, logs: [{ line: 1 }] },
    { path: "src/a/A.java", sizeBytes: 10, swallowed: [{ line: 2 }] },
    { path: "src/a/Quiet.java", sizeBytes: 10 },
    { path: "src/test/ATest.java", sizeBytes: 10, logs: [{ line: 3 }] }] };
  assert.deepEqual(planLogs(m).map((b) => b.map((f) => f.path)), [["src/a/A.java", "src/b/B.java"]]);
  assert.equal(planLogs(m, { includeTests: true })[0].length, 3);
  assert.equal(planLogs(m, { maxFiles: 1 }).length, 2);
});

test("log_report: counts and the cross-file candidates", async () => {
  const { report, norm } = await import("../skills/code-knowledge/scripts/log_report.mjs");
  const call = (line, level, template, extra = {}) => ({ line, via: "wrapper", level, template, form: "literal",
                                                          args: [], inHandler: false, ...extra });
  const m = { logging: { wrappers: ["AppLog"] }, files: [
    { path: "src/a/A.java", logs: [call(1, "error", "Failed to load user {}", { args: ["id"] }),
                                   call(2, "info", "failed to load user {}", { inHandler: true }),
                                   call(3, "warn", "refused"), call(4, "info", "token {}", { args: ["user.getToken()"] })],
      swallowed: [{ line: 9, empty: true, returns: false }] },
    { path: "src/test/ATest.java", logs: [call(1, "error", "x")] }] };
  const r = report(m);
  assert.equal(r.files, 1);
  assert.equal(r.calls, 4);
  assert.deepEqual(r.byLevel, { error: 1, info: 2, warn: 1 });
  assert.equal(r.inconsistent.length, 1);
  assert.deepEqual(r.inconsistent[0].levels, { error: 1, info: 1 });
  assert.deepEqual(r.lowInHandler.sites, ["src/a/A.java:2"]);
  assert.deepEqual(r.noContext.sites, ["src/a/A.java:3"]);
  assert.deepEqual(r.sensitiveArgs.sites, [{ site: "src/a/A.java:4", arg: "user.getToken()" }]);
  assert.deepEqual(r.swallowed, { total: 1, empty: 1, returns: 0 });
  assert.equal(norm("Saved 3 rows for {}"), norm("saved 12 rows for %s"));
  const { sensitiveArg } = await import("../skills/code-knowledge/scripts/log_report.mjs");
  assert.deepEqual(["className", "user.getToken()", "apiKey", "API_KEY", "resetPin", "pinned", "tokenizer"].map(sensitiveArg),
                   [false, true, true, true, true, false, false]);
  const { objectArg } = await import("../skills/code-knowledge/scripts/log_report.mjs");
  assert.deepEqual(["request", "this.user", "JSON.stringify(payload)", "str(order)", "user.getId()", "userId", "e", "ctx"]
    .map(objectArg), [true, true, true, true, false, false, false, false]);
  const r2 = report({ files: [{ path: "src/B.java", logs: [call(1, "info", "saving {}", { args: ["request"] }),
                                                            call(2, "info", "pw {}", { args: ["password"] })] }] });
  assert.deepEqual(r2.objectArgs.sites, [{ site: "src/B.java:1", arg: "request" }]);
  assert.equal(r2.sensitiveArgs.count, 1);
});

test("logs@0.2: loggers named for their purpose, lane receivers, a level passed as a later argument, no match inside a word", () => {
  const src = [
    "class X {",
    "  void a() {",
    "    _securityLog.info(json); auditLogger.warn(\"x\"); AUDIT_LOG.error(\"y\");",
    "    catalog.info(\"no\"); dialog.warn(\"no\");",
    "    _log.log(null, _className, LocationAwareLogger.WARN_INT, \"failed: \" + e.getMessage(), null, e);",
    "    myAudit.info(\"lane\");",
    "  }",
    "}"].join("\n");
  const { logs } = extractLogs("java", src, { receivers: ["myAudit"] });
  assert.deepEqual(logs.map((l) => [l.receiver, l.level]), [
    ["_securityLog", "info"], ["auditLogger", "warn"], ["AUDIT_LOG", "error"], ["_log", "warn"], ["myAudit", "info"]]);
  assert.equal(logs[3].template, "failed: {}");
  assert.equal(extractLogs("java", src).logs.length, 4, "myAudit only with the lane's receiver");
});
