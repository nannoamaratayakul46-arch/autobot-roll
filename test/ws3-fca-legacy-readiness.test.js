"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("production and lockfile remain pinned to the verified 3.5.2 package", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.dependencies?.["ws3-fca"], "3.5.2");
  assert.equal(lock.packages?.[""]?.dependencies?.["ws3-fca"], "3.5.2");
  assert.equal(lock.packages?.["node_modules/ws3-fca"]?.version, "3.5.2");
  assert.equal(pkg.dependencies?.["ws3-fca-legacy"], undefined);
  assert.equal(pkg.devDependencies?.["ws3-fca-legacy"], undefined);
});

test("the 3.5.2 login path keeps its verified appState shape and mandatory proxy", () => {
  const runtime = read("index.js");
  assert.match(runtime, /const \{ login \} = require\(["']ws3-fca["']\)/);
  assert.match(runtime, /login\(\s*\{\s*appState:\s*loginInput\s*\}/);
  assert.match(runtime, /proxy:\s*getMessengerProxyUrl\(\)/);
  assert.match(runtime, /verifyMessengerProxy\(\)/);
});

test("the 3.5.2-only patch preserves MQTT proxy routing and fail-closed behavior", () => {
  const patch = read("scripts/patch-ws3-fca.js");
  assert.match(patch, /ws3-fca@3\.5\.2/);
  assert.match(patch, /ECLIPSE_WS3_FCA_MQTT_ROOT_PROXY_AGENT_V1/);
  assert.match(patch, /instrumentAgent\(new HttpsProxyAgent\(ctx\.globalOptions\.proxy\)\)/);
  assert.match(patch, /Messenger MQTT proxy is required; refusing direct WebSocket transport/);
  assert.match(patch, /did not match the verified fb_dtsg extraction line/);
});

test("the current send adapter requires the 3.5.2 Promise API, not the legacy callback contract", () => {
  const routing = read("messengerSendRouting.js");
  assert.match(routing, /ws3-fca 3\.5\.2 send API did not return a Promise/);
  assert.match(routing, /Promise\.resolve\(result\)/);
  assert.match(read("docs/ws3-fca-3.5.2-compatibility.md"), /Standard `sendMessage` is called with/);
});

test("legacy engine cannot be selected before a verified compatibility implementation exists", () => {
  const runtime = read("index.js") + read("platformRuntimeControl.js");
  assert.doesNotMatch(runtime, /ws3-fca-legacy/);
  assert.doesNotMatch(runtime, /messengerFcaEngine|fcaEngineSelection/);
});

test("legacy readiness gate explicitly blocks selector exposure until proxy and delivery tests pass", () => {
  const readiness = read("docs/ws3-fca-2.0.1-legacy-engine-readiness.md");
  assert.match(readiness, /Unresolved:/);
  assert.match(readiness, /proxy support exists/);
  assert.doesNotMatch(readiness, /2\.0\.1 package predates the proxy support/);
  assert.match(readiness, /does not silently fall back to direct Render egress/);
  assert.match(readiness, /No dashboard selector is exposed until the backend can enforce these rules/);
  assert.match(readiness, /does not claim the 2\.0\.1 package has passed any live authentication/);
});


test("legacy package probe is isolated, static-only, and cannot start a Messenger session", () => {
  const probe = read("tools/ws3-fca-legacy-probe/probe.js");
  const workflow = read(".github/workflows/ws3-fca-legacy-probe.yml");
  assert.match(workflow, /ws3-fca@2\.0\.1/);
  assert.match(workflow, /--ignore-scripts/);
  assert.match(workflow, /\.install\/package/);
  assert.match(probe, /Static-only inspection/);
  assert.match(probe, /new vm\.Script\(source/);
  assert.match(probe, /functionSignatures:\s*\[\]/);
  assert.match(probe, /signaturePattern/);
  assert.doesNotMatch(probe, /require\s*\(\s*["']ws3-fca["']\s*\)/);
  assert.doesNotMatch(probe, /\.login\s*\(/);
  assert.match(probe, /networkOpened:\s*false/);
});
