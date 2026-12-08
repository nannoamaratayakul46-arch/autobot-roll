"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("legacy proxy prototype is isolated and refuses package drift", () => {
  const patch = read("tools/ws3-fca-legacy-probe/patch.js");
  const workflow = read(".github/workflows/ws3-fca-legacy-probe.yml");
  assert.match(patch, /LEGACY_FCA_PROBE_DIR/);
  assert.match(patch, /metadata\.name !== "ws3-fca" \|\| metadata\.version !== "2\.0\.1"/);
  assert.match(patch, /messengerProxyUsage\.js/);
  assert.match(patch, /replaceExactly/);
  assert.match(patch, /ECLIPSE_WS3_FCA_LEGACY_SEND_ADAPTER_V1/);
  assert.match(patch, /ECLIPSE_WS3_FCA_LEGACY_GROUP_ADAPTERS_V1/);
  assert.match(patch, /api\.gcmember = async function eclipseLegacyGroupMemberAdapter/);
  assert.match(patch, /api\.gcrule = function eclipseLegacyGroupAdminAdapter/);
  assert.match(patch, /Array\.isArray\(cookie\.appState\)/);
  assert.match(patch, /options\.proxy === null/);
  assert.match(patch, /globalOptions\.__eclipseExplicitDirect/);
  assert.match(patch, /cookie = cookie\.appState/);
  assert.match(patch, /legacySendMessage\.call\(api, message, threadID, undefined, replyToMessageID, legacyIsGroup\)/);
  assert.match(patch, /typeof isSingleUser === \\"boolean\\" \? !isSingleUser : undefined/);
  assert.match(patch, /node:vm/);
  assert.match(workflow, /Apply fail-closed proxy patch to isolated legacy package/);
  assert.match(workflow, /tools\/ws3-fca-legacy-probe\/patch\.js/);
  assert.match(workflow, /tools\/ws3-fca-legacy-probe\/api-adapter-smoke\.js/);
  assert.match(workflow, /tools\/ws3-fca-legacy-probe\/login-adapter-smoke\.js/);
  assert.match(workflow, /tools\/ws3-fca-legacy-probe\/package-login-smoke\.js/);
  assert.doesNotMatch(patch, /require\s*\(\s*packageRoot\s*\)/);
  assert.doesNotMatch(patch, /\.login\s*\(/);
});

test("legacy HTTP transport requires an explicit mode and meters proxy sockets", () => {
  const patch = read("tools/ws3-fca-legacy-probe/patch.js");
  assert.match(patch, /Messenger proxy is required; refusing direct HTTP transport/);
  assert.match(patch, /ECLIPSE_MESSENGER_PROXY_MODE/);
  assert.match(patch, /direct/);
  assert.match(patch, /eclipseProxyUsage\.isAllowed\(\)/);
  assert.match(patch, /agent\.addRequest/);
  assert.match(patch, /trackSocket/);
  assert.match(patch, /instrumentAgent/);
  assert.match(patch, /request/);
  assert.match(patch, /defaults/);
  assert.match(patch, /agent: eclipseProxyUsage\.instrumentAgent\(agent\), proxy: false/);
});

test("legacy MQTT transport cannot silently omit the proxy agent", () => {
  const patch = read("tools/ws3-fca-legacy-probe/patch.js");
  assert.match(patch, /Messenger MQTT proxy is required; refusing direct WebSocket transport/);
  assert.match(patch, /agent\.addRequest/);
  assert.match(patch, /trackSocket/);
  assert.match(patch, /instrumentAgent/);
  assert.match(patch, /ECLIPSE_MESSENGER_PROXY_MODE/);
  assert.match(patch, /direct/);
});

test("legacy probe fails unless all patched transport and metering guards are present", () => {
  const probe = read("tools/ws3-fca-legacy-probe/probe.js");
  assert.match(probe, /legacyProxyPatch/);
  assert.match(probe, /loginGuard/);
  assert.match(probe, /loginInputAdapter/);
  assert.match(probe, /explicitDirectMode/);
  assert.match(probe, /httpGuard/);
  assert.match(probe, /mqttGuard/);
  assert.match(probe, /httpMeter/);
  assert.match(probe, /mqttMeter/);
  assert.match(probe, /sendAdapter/);
  assert.match(probe, /groupMemberAdapter/);
  assert.match(probe, /groupAdminAdapter/);
  assert.match(probe, /did not prove every login, HTTP, MQTT, and usage-meter guard/);
});
