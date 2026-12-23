// Tests for skills/code-knowledge/scripts/census.mjs and the shipped packs.
// Run: node --test tests/   (Node 18+, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { census, loadPacks, scopeExcludes } from "../skills/code-knowledge/scripts/census.mjs";

function write(root, rel, text) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "census-"));
  const lib = join(base, "shop-core"), app = join(base, "shop-api"), gw = join(base, "shop-gateway"), tool = join(base, "tools");
  write(lib, "pom.xml", `<project><artifactId>shop-core</artifactId>
  <dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>`);
  write(lib, "src/main/java/acme/core/TenantFilter.java", `package acme.core;
import org.springframework.core.annotation.Order;
import jakarta.servlet.Filter;
// implements Filter in a comment must not count
@Order(-2)
public class TenantFilter implements Filter {
}
`);
  write(lib, "src/main/java/acme/core/AccessGuard.java", `package acme.core;
import org.springframework.stereotype.Component;
public class AccessGuard {
}
`);
  write(app, "pom.xml", `<project><artifactId>shop-api</artifactId>
  <!-- shop-gateway fronts this service -->
  <dependencies>
    <dependency><artifactId>shop-core</artifactId></dependency>
    <dependency><artifactId>postgresql</artifactId><groupId>org.postgresql</groupId></dependency>
    <dependency><artifactId>spring-boot-starter-data-redis</artifactId></dependency>
  </dependencies></project>`);
  write(app, "Dockerfile", `FROM eclipse-temurin:21\nENV DB_PASSWORD=hunter2\nENTRYPOINT ["java", "-jar", "/app.jar", "--api_key=abc123"]\n`);
  write(app, "src/main/java/acme/api/ApiServer.java", `package acme.api;
import org.springframework.boot.SpringApplication;
@SpringBootApplication
@ComponentScan({"acme.core", "acme.api"})
public class ApiServer {
  public static void main(String[] a) { SpringApplication.run(ApiServer.class, a); }
}
`);
  write(app, "src/main/java/acme/api/OrderController.java", `package acme.api;
import org.springframework.web.bind.annotation.*;
@RestController
public class OrderController {
  @GetMapping("/orders/{id}") public Object get() { return null; }
  @Scheduled(cron = "0 0 * * * *") public void nightly() {}
}
`);
  write(app, "src/main/java/acme/api/Order.java", `package acme.api;\nimport org.springframework.data.annotation.Id;\n@Entity\n@Table(name = "orders")\npublic class Order {}\n`);
  write(app, "src/main/resources/application.yml", `server:\n  port: 8080\nspring:\n  datasource:\n    password: hunter2\n  security:\n    oauth2:\n      client-secret: s3cret\n`);
  write(app, "src/main/resources/db/migration/V1__init.sql", "CREATE TABLE orders (id bigint);\nALTER TABLE orders ADD COLUMN total int;\n");
  write(app, "README.md", "# shop api\n");
  write(gw, "package.json", JSON.stringify({ name: "shop-gateway", scripts: { start: "node server.js" }, dependencies: { express: "4", axios: "1" } }));
  write(gw, "server.js", `const express = require('express');
const app = express();
app.use(helmet());
app.use('/api', (req, res, next) => next());
app.get('/health', (req, res) => res.send('ok'));
app.listen(3000);
`);
  write(tool, "main.c", "int main(void) { return 0; }\n");
  return { base, lib, app, gw, tool };
}

test("census: packs, frameworks, middleware, mains, routes, entries, schema, docs", () => {
  const f = fixture();
  const r = census([{ name: "shop-core", folder: f.lib }, { name: "shop-api", folder: f.app }, { name: "shop-gateway", folder: f.gw }]);
  const [core, api, gw] = r.codebases;
  assert.deepEqual(core.summary.packs, ["spring"]);
  assert.equal(core.detail.middleware.length, 1, "comment line and import line don't count");
  assert.equal(core.detail.middleware[0].what, "servlet filter");
  assert.ok(core.detail.registration.some((x) => x.text === "@Order(-2)"));
  assert.ok(core.summary.unclassified.some((u) => u.path.endsWith("AccessGuard.java")), "middleware-like name no pack explained");
  assert.ok(!core.summary.unclassified.some((u) => u.path.endsWith("TenantFilter.java")));

  assert.ok(api.summary.mains.some((m) => m.path.endsWith("ApiServer.java")));
  assert.equal(api.summary.routes, 1);
  assert.deepEqual(api.detail.entries.map((e) => e.type), ["schedule"]);
  assert.ok(api.detail.wiring.some((w) => w.what === "component scan"));
  assert.ok(api.detail.schema.some((s) => s.what === "orm entity"));
  assert.ok(api.detail.schema.some((s) => /2 DDL/.test(s.what)));
  assert.deepEqual(api.detail.docs, ["README.md"]);
  assert.ok(api.summary.outbound.includes("database:postgresql") && api.summary.outbound.includes("cache:redis"));

  assert.deepEqual(gw.summary.packs, ["express"]);
  assert.ok(gw.summary.frameworks.includes("express"));
  assert.ok(gw.summary.mains.some((m) => m.path === "server.js"));
  assert.ok(gw.detail.middleware.length >= 2);
  assert.ok(gw.summary.deployableCandidates.some((d) => d.what === "npm script start" && d.command === "node server.js"));
  assert.ok(gw.summary.outbound.includes("http-client"));
});

test("census: dependsOn from build files, not from comments", () => {
  const f = fixture();
  const r = census([{ name: "shop-core", folder: f.lib }, { name: "shop-api", folder: f.app }, { name: "shop-gateway", folder: f.gw }]);
  const by = Object.fromEntries(r.codebases.map((c) => [c.name, c.summary.dependsOn]));
  assert.deepEqual(by["shop-api"], ["shop-core"]);
  assert.deepEqual(by["shop-core"], []);
  assert.deepEqual(by["shop-gateway"], []);
});

test("census: no values leave the machine — key names only, run commands redacted", () => {
  const f = fixture();
  const r = census([{ name: "shop-api", folder: f.app }]);
  const all = JSON.stringify(r);
  assert.ok(!all.includes("hunter2") && !all.includes("s3cret") && !all.includes("abc123"));
  const cfg = r.codebases[0].detail.config[0];
  assert.deepEqual(cfg.keys.map((k) => k.key), ["server.port", "spring.security.oauth2.client-secret"]);
  const entry = r.codebases[0].summary.deployableCandidates.find((d) => d.what === "container entry");
  assert.match(entry.command, /api_key=\*\*\*/);
});

test("census: languages without a pack are unclassified; generic mains still found", () => {
  const f = fixture();
  const r = census([{ name: "tools", folder: f.tool }]);
  const s = r.codebases[0].summary;
  assert.deepEqual(s.packs, []);
  assert.ok(s.unclassified.some((u) => /no pack covers c$/.test(u.what)));
  assert.ok(s.mains.some((m) => m.kind === "c/c++ main"));
});

test("census: a local pack is added, and replaces a shipped pack of the same name", () => {
  const f = fixture();
  const dir = mkdtempSync(join(tmpdir(), "packs-"));
  writeFileSync(join(dir, "inhouse.json"), JSON.stringify({ name: "inhouse", languages: ["java"], detect: ["acme\\.core"],
    middleware: [{ pattern: "class\\s+\\w+Guard\\b", what: "in-house guard" }] }));
  const r = census([{ name: "shop-core", folder: f.lib }], { packDirs: [dir] });
  const s = r.codebases[0];
  assert.deepEqual(s.summary.localPacks, ["inhouse"]);
  assert.ok(s.detail.middleware.some((m) => m.what === "in-house guard"));
  assert.ok(!s.summary.unclassified.some((u) => u.path.endsWith("AccessGuard.java")));

  writeFileSync(join(dir, "spring.json"), JSON.stringify({ name: "spring", languages: ["java"], detect: ["never-matches-anything"] }));
  const r2 = census([{ name: "shop-core", folder: f.lib }], { packDirs: [dir] });
  assert.ok(!r2.codebases[0].summary.packs.includes("spring"));
});

test("packs: every shipped pack parses and its patterns compile", () => {
  const { packs } = loadPacks();
  assert.ok(packs.size >= 9);
  const dir = new URL("../skills/code-knowledge/packs/", import.meta.url).pathname;
  for (const f of readdirSync(dir)) {
    const p = JSON.parse(readFileSync(join(dir, f), "utf-8"));
    const pats = [];
    for (const k of ["main", "middleware", "registration", "route", "entry", "wiring", "schema", "runMarkers"]) for (const m of p[k] || []) pats.push(m.pattern);
    for (const v of Object.values(p.frameworks || {})) pats.push(v);
    for (const v of p.detect || []) pats.push(v);
    for (const v of (p.config || {}).files || []) pats.push(v);
    for (const s of Object.values(p.suspects || {})) for (const m of s) pats.push(m.pattern);
    for (const pat of pats) assert.doesNotThrow(() => new RegExp(pat.replace(/^\(\?i\)/, "")), `${f}: ${pat}`);
  }
});

test("census: an exclusion named for a codebase applies to that codebase only", () => {
  const f = fixture();
  const all = census([{ name: "shop-core", folder: f.lib }, { name: "shop-api", folder: f.app }]);
  const files = (r) => Object.fromEntries(r.codebases.map((c) => [c.summary.name || c.name, c.summary.files]));
  const before = files(all);
  // "src/" for shop-core only: shop-api keeps its sources; README.md (no prefix) goes from every codebase
  const r = census([{ name: "shop-core", folder: f.lib }, { name: "shop-api", folder: f.app }],
                   { excludes: ["shop-core: src/", "README.md"] });
  const after = files(r);
  assert.equal(after["shop-core"], before["shop-core"] - 2, "shop-core loses its two source files");
  assert.equal(after["shop-api"], before["shop-api"] - 1, "shop-api loses only its README");
  // a prefix that names no codebase is not a scope: the whole text is the pattern, for every codebase
  const pick = scopeExcludes(["other: x/", "shop-api:dist/", "logs/"], ["shop-core", "shop-api"]);
  assert.deepEqual(pick("shop-core"), ["other: x/", "logs/"]);
  assert.deepEqual(pick("shop-api"), ["other: x/", "logs/", "dist/"]);
});

test("web app packs: React routes, guards, interceptors and browser markers", () => {
  const base = mkdtempSync(join(tmpdir(), "census-web-"));
  const web = join(base, "shop-web");
  write(web, "package.json", JSON.stringify({ name: "shop-web", scripts: { dev: "vite" },
    dependencies: { react: "19", "@tanstack/react-router": "1", axios: "1" } }));
  write(web, "src/main.tsx", `import { createRoot } from "react-dom/client";
import { createRouter } from "@tanstack/react-router";
const router = createRouter({ routeTree });
createRoot(document.getElementById("root")!).render(<App />);
`);
  write(web, "src/routes/docs.tsx", `import { createFileRoute, redirect } from "@tanstack/react-router";
import React from "react";
export const Route = createFileRoute("/docs")({
  beforeLoad: () => { if (!localStorage.getItem("auth")) throw redirect({ to: "/login" }); },
  component: Docs,
});
function Docs() { return <div dangerouslySetInnerHTML={{ __html: preview }} onClick={() => share()} />; }
`);
  write(web, "src/api.ts", `import axios from "axios";
import React from "react";
const api = axios.create({ baseURL: import.meta.env.VITE_API_URL });
api.interceptors.request.use((c) => c);
window.addEventListener("message", (e) => handle(e.data));
`);
  const [cb] = census([{ name: "shop-web", folder: web }]).codebases;
  assert.ok(cb.summary.packs.includes("react") && cb.summary.packs.includes("browser"), cb.summary.packs.join());
  assert.ok(cb.summary.frameworks.includes("tanstack-router"));
  const what = (list) => new Set(list.map((x) => x.what));
  assert.ok(what(cb.detail.routes).has("file route"));
  assert.ok(what(cb.detail.middleware).has("route guard (beforeLoad)") && what(cb.detail.middleware).has("axios interceptor"));
  assert.ok(what(cb.detail.registration).has("tanstack router setup"));
  assert.ok(cb.detail.mains.some((m) => m.kind === "app mount"));
  assert.deepEqual(cb.summary.browser, { "browser-data": 1, "raw-html": 1, "build-setting": 1, message: 1 });
});

const setOf = (list, k = "what") => new Set(list.map((x) => x[k]));

test("mobile packs: iOS in Swift", () => {
  const app = join(mkdtempSync(join(tmpdir(), "census-ios-")), "shop-ios");
  write(app, "Package.swift", "// swift-tools-version:5.9\n");
  write(app, "Shop/ShopApp.swift", `// The app
import SwiftUI

@main
struct ShopApp: App {
  var body: some Scene { WindowGroup { TabView { OrdersView() } }.backgroundTask(.appRefresh("sync")) { } }
}
`);
  write(app, "Shop/OrdersView.swift", `import SwiftUI
struct OrdersView: View {
  @AppStorage("lastTab") var lastTab = ""
  var body: some View {
    NavigationStack { Button("Refresh") { load() } }
      .onOpenURL { open($0) }
  }
}
func token() { SecItemCopyMatching(query, &item) }
`);
  const [cb] = census([{ name: "shop-ios", folder: app }]).codebases;
  assert.ok(cb.summary.packs.includes("ios") && cb.summary.packs.includes("device"), cb.summary.packs.join());
  assert.ok(!cb.summary.packs.includes("browser"));
  assert.ok(cb.summary.frameworks.includes("swiftui"));
  assert.ok(setOf(cb.detail.mains, "kind").has("app start"));
  assert.ok(setOf(cb.detail.routes).has("navigation stack") && setOf(cb.detail.routes).has("tab bar"));
  const entries = setOf(cb.detail.entries);
  for (const e of ["user action handler", "link handler", "background work"]) assert.ok(entries.has(e), e);
  assert.deepEqual(cb.summary.browser, { "device-data": 2 });
});

test("mobile packs: Android in Kotlin, with its manifest", () => {
  const app = join(mkdtempSync(join(tmpdir(), "census-android-")), "shop-android");
  write(app, "build.gradle.kts", `plugins { id("com.android.application") }\n`);
  write(app, "src/main/AndroidManifest.xml", `<manifest>
  <uses-permission android:name="android.permission.CAMERA" />
  <application android:usesCleartextTraffic="true">
    <activity android:name=".MainActivity" android:exported="true">
      <action android:name="android.intent.action.MAIN" />
    </activity>
  </application>
</manifest>
`);
  write(app, "src/main/java/acme/MainActivity.kt", `package acme
import androidx.compose.material3.Button
import retrofit2.Retrofit
class MainActivity : ComponentActivity() {
  fun nav() { NavHost(c, "orders") { composable("orders") { Button(onClick = { save() }) { } } } }
  val prefs = getSharedPreferences("app", 0)
  val api = Retrofit.Builder()
}
class SyncWorker(c: Context) : CoroutineWorker(c, p)
`);
  const [cb] = census([{ name: "shop-android", folder: app }]).codebases;
  assert.ok(cb.summary.packs.includes("android") && cb.summary.packs.includes("device"), cb.summary.packs.join());
  assert.ok(cb.summary.frameworks.includes("compose") && cb.summary.frameworks.includes("retrofit"));
  assert.ok(setOf(cb.detail.mains, "kind").has("launcher activity"));
  assert.ok(setOf(cb.detail.routes).has("compose route") && setOf(cb.detail.routes).has("activity or fragment"));
  assert.deepEqual(cb.summary.browser, { permission: 1, transport: 1, "device-data": 1 });
  assert.ok(setOf(cb.detail.entries, "type").has("schedule"));
});

test("mobile packs: React Native and Flutter", () => {
  const base = mkdtempSync(join(tmpdir(), "census-rn-"));
  const rn = join(base, "shop-rn"), fl = join(base, "shop-flutter");
  write(rn, "package.json", JSON.stringify({ name: "shop-rn", dependencies: { "react-native": "0.80" } }));
  write(rn, "App.tsx", `import React from "react";
import { Pressable } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
export default function App() {
  return <NavigationContainer linking={linking}><Stack.Screen name="Orders" /><Pressable onPress={() => send()} /></NavigationContainer>;
}
AsyncStorage.setItem("token", t);
`);
  write(fl, "pubspec.yaml", "name: shop\n");
  write(fl, "lib/main.dart", `import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
void main() => runApp(const App());
final router = GoRouter(routes: [
  GoRoute(path: '/orders', builder: (c, s) => ElevatedButton(onPressed: load, child: x)),
]);
final storage = FlutterSecureStorage();
`);
  const [a, b] = census([{ name: "shop-rn", folder: rn }, { name: "shop-flutter", folder: fl }]).codebases;
  assert.ok(a.summary.packs.includes("react-native") && a.summary.frameworks.includes("react-navigation"), a.summary.packs.join());
  assert.ok(setOf(a.detail.routes).has("navigator screen") && setOf(a.detail.entries).has("user action handler"));
  assert.deepEqual(a.summary.browser, { "device-data": 1 });
  assert.ok(b.summary.packs.includes("flutter") && b.summary.frameworks.includes("go_router"), b.summary.packs.join());
  assert.equal(b.summary.languages.dart, 1);
  assert.ok(setOf(b.detail.mains, "kind").has("app start") && setOf(b.detail.routes).has("route"));
  assert.deepEqual(b.summary.browser, { "device-data": 1 });
});

test("a server's census doesn't pick up the mobile packs", () => {
  const out = census([{ name: "shop-api", folder: fixture().app }]).codebases[0];
  for (const p of ["ios", "android", "react-native", "flutter", "device"]) assert.ok(!out.summary.packs.includes(p), p);
});
