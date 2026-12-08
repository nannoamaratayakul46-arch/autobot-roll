"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("production Messenger engine remains pinned to the verified 3.5.2 adapter", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies?.["ws3-fca"], "3.5.2");
  assert.equal(pkg.dependencies?.["ws3-fca-legacy"], undefined);
  assert.equal(pkg.devDependencies?.["ws3-fca-legacy"], undefined);
});

test("the 3.5.2 postinstall patch is not generalized to legacy package versions", () => {
  const patch = read("scripts/patch-ws3-fca.js");
  assert.match(patch, /ws3-fca/);
  assert.match(patch, /3\.5\.2/);
  assert.match(patch, /buildAPI\.js/);
  assert.match(patch, /did not match the verified fb_dtsg extraction line/);
});

test("legacy engine cannot be selected before a verified compatibility implementation exists", () => {
  const runtime = read("index.js") + read("platformRuntimeControl.js");
  assert.doesNotMatch(runtime, /ws3-fca-legacy/);
  assert.doesNotMatch(runtime, /messengerFcaEngine|fcaEngineSelection/);
});

test("legacy readiness gate explicitly blocks selector exposure until proxy and delivery tests pass", () => {
  const readiness = read("docs/ws3-fca-2.0.1-legacy-engine-readiness.md");
  assert.match(readiness, /Hard blocker/);
  assert.match(readiness, /does not silently fall back to direct Render egress/);
  assert.match(readiness, /No dashboard selector is exposed until the backend can enforce these rules/);
  assert.match(readiness, /does not claim the 2\.0\.1 package has passed any live authentication/);
});
