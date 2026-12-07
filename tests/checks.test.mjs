// Tests for skills/code-knowledge/scripts/checks.mjs (the pre-pass security checklist).
// Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { CORE_RULES, compileRules, runChecks, ruleTable, appRules, MAX_LINES_PER_RULE, withLogNames } from "../skills/code-knowledge/scripts/checks.mjs";
import { startInputs } from "../skills/code-knowledge/scripts/plan_batches.mjs";

const core = compileRules(CORE_RULES);
const ids = (hits) => hits.map((h) => h.rule).sort();

test("every core rule compiles and has the fields the server needs", () => {
  assert.deepEqual(core.errors, []);
  for (const r of CORE_RULES) {
    assert.match(r.id, /^core\.[a-z-]+$/);
    assert.ok(r.title && r.ask && r.category, r.id);
  }
  assert.equal(new Set(CORE_RULES.map((r) => r.id)).size, CORE_RULES.length);
});

test("typical risky lines hit their rule; literals and comments don't", () => {
  const java = [
    'String body = restTemplate.getForObject(target, String.class);',
    'File f = new File(baseDir + name);',
    'response.sendRedirect(returnUrl);',
    'ObjectInputStream in = new ObjectInputStream(stream);',
    'String sql = "SELECT * FROM t WHERE a = " + value;',
    'long tenantId = Long.parseLong(request.getHeader("X-Tenant-Id"));',
    'long id = Util.asLong(guestCookie); // from @CookieValue("guest-id")',
    'public Result register(@CookieValue(value = "guest-id") String c) {',
    'int code = new Random().nextInt(999999);',
    'LOG.info("reset token {}", token);',
    '// response.sendRedirect(returnUrl);',
    'String home = restTemplate.getForObject("https://example.com", String.class);',
  ].join("\n");
  const hits = runChecks(core.rules, "src/main/java/acme/Thing.java", "java", java);
  const got = Object.fromEntries(hits.map((h) => [h.rule, h.lines]));
  assert.deepEqual(got["core.outbound-url"], [1]);
  assert.deepEqual(got["core.file-path"], [2]);
  assert.deepEqual(got["core.redirect"], [3]);
  assert.ok(got["core.deserialize"].includes(4));
  assert.deepEqual(got["core.query-built"], [5]);
  assert.ok(got["core.header-trust"].includes(6) && got["core.identity-from-request"].includes(6));
  assert.ok(got["core.identity-from-request"].includes(8));
  assert.deepEqual(got["core.weak-random"], [9]);
  assert.deepEqual(got["core.sensitive-log"], [10]);
});

test("python and javascript patterns", () => {
  const py = 'requests.get(url, timeout=5)\nsubprocess.run(cmd, shell=True)\ndata = pickle.loads(blob)\nyaml.load(s, Loader=yaml.SafeLoader)\n';
  assert.deepEqual(ids(runChecks(core.rules, "app/fetch.py", "python", py)),
    ["core.command", "core.deserialize", "core.outbound-url"]);
  const js = 'el.innerHTML = msg;\nconst r = await fetch(req.query.url);\nres.redirect(req.query.next);\n';
  assert.deepEqual(ids(runChecks(core.rules, "web/app.js", "javascript", js)),
    ["core.outbound-url", "core.raw-html", "core.redirect"]);
});

test("tests, other languages, entry-only and path-scoped rules", () => {
  const line = 'response.sendRedirect(returnUrl);';
  assert.deepEqual(runChecks(core.rules, "src/test/java/acme/ThingTest.java", "java", line), []);
  assert.deepEqual(runChecks(core.rules, "README.md", "markdown", line), []);
  const upload = "public void put(MultipartFile file) {}";
  assert.ok(!ids(runChecks(core.rules, "src/A.java", "java", upload)).includes("core.upload"));
  assert.ok(ids(runChecks(core.rules, "src/A.java", "java", upload, { hasEntry: true })).includes("core.upload"));
  const guard = "if (ctx.isInternal()) return true;";
  assert.ok(ids(runChecks(core.rules, "src/security/AclGuard.java", "java", guard)).includes("core.guard-default"));
  assert.ok(!ids(runChecks(core.rules, "src/service/OrderService.java", "java", guard)).includes("core.guard-default"));
});

test("a rule reports at most MAX_LINES_PER_RULE lines", () => {
  const text = Array(20).fill('LOG.info("token " + token);').join("\n");
  const [h] = runChecks(core.rules, "src/A.java", "java", text).filter((x) => x.rule === "core.sensitive-log");
  assert.equal(h.lines.length, MAX_LINES_PER_RULE);
});

test("knowledge-base rules: listCodeCheckRules result, inactive dropped, bad pattern reported", () => {
  const res = { ok: true, result: { data: { rules: [
    { id: "app.run-as-tenant", title: "runAsTenant called", category: "tenant-isolation", ask: "Who may switch?",
      pattern: "runAsTenant\\(", languages: ["java"], active: true },
    { id: "app.old", title: "x", pattern: "x", active: false },
    { id: "app.bad", title: "bad", pattern: "(", active: true }] } } };
  const rules = appRules(res);
  assert.deepEqual(rules.map((r) => r.id), ["app.run-as-tenant", "app.bad"]);
  const c = compileRules(rules);
  assert.equal(c.errors.length, 1);
  assert.match(c.errors[0], /app\.bad/);
  const hits = runChecks(c.rules, "src/A.java", "java", "AccessControlUtil.runAsTenant(5, () -> {});");
  assert.deepEqual(hits, [{ rule: "app.run-as-tenant", lines: [1] }]);
  assert.deepEqual(ruleTable(c.rules, ["app.run-as-tenant"]),
    [{ id: "app.run-as-tenant", title: "runAsTenant called", category: "tenant-isolation", ask: "Who may switch?" }]);
});

test("startCodeScan inputs carry each file's checks and the rule table", () => {
  const m = { repo: { remoteUrl: "u", branch: "main", headCommit: "h" },
    files: [{ path: "a.java", contentHash: "x", checks: [{ rule: "core.redirect", lines: [3] }] }, { path: "b.java", contentHash: "y" }],
    checkRules: [{ id: "core.redirect", title: "t", category: "redirect", ask: "q" }] };
  const s = startInputs(m);
  assert.deepEqual(s.manifest[0].checks, [{ rule: "core.redirect", lines: [3] }]);
  assert.ok(!("checks" in s.manifest[1]));
  assert.equal(s.checkRules[0].id, "core.redirect");
});

test("the sensitive-log check also covers the codebase's own logging names", () => {
  const src = 'class A {\n  void f() {\n    Audit.save("reset", "token=" + token);\n    AppLog.warn("password " + p);\n  }\n}\n';
  const hits = (rules) => runChecks(compileRules(rules).rules, "src/A.java", "java", src)
    .filter((h) => h.rule === "core.sensitive-log").flatMap((h) => h.lines);
  assert.deepEqual(hits(CORE_RULES), [4], "a name with log in it is found without the setup");
  assert.deepEqual(hits(withLogNames(CORE_RULES, ["Audit", "bad name", "AppLog"])), [3, 4]);
  assert.equal(withLogNames(CORE_RULES, []), CORE_RULES);
});
