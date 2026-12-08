"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PROBE_DIR ||
  path.join(__dirname, ".install", "package")
);
const source = fs.readFileSync(path.join(packageRoot, "index.js"), "utf8");
const startMarker = "// ECLIPSE_WS3_FCA_LEGACY_FAIL_CLOSED_PROXY_V1";
const endMarker = "  const defaultOptions";
const start = source.indexOf(startMarker);
const end = source.indexOf(endMarker, start);
if (start < 0 || end < 0) throw new Error("Patched legacy login guard block was not found.");
const guard = source.slice(start, end);

function evaluate(cookie, options, envMode) {
  const context = {
    cookie,
    options,
    globalOptions: {},
    process: { env: { ECLIPSE_MESSENGER_PROXY_MODE: envMode || "" } }
  };
  vm.runInNewContext(guard, context, { filename: "legacy-login-guard.js" });
  return context;
}

function main() {
  const appState = [{ key: "c_user", value: "123" }];
  const proxyMode = evaluate({ appState }, { proxy: "http://proxy.example:8080" });
  assert.deepEqual(JSON.parse(JSON.stringify(proxyMode.cookie)), appState);
  assert.equal(proxyMode.globalOptions.__eclipseExplicitDirect, false);
  assert.equal(proxyMode.options.proxy, "http://proxy.example:8080");

  const dashboardDirect = evaluate({ appState }, { proxy: null });
  assert.deepEqual(JSON.parse(JSON.stringify(dashboardDirect.cookie)), appState);
  assert.equal(dashboardDirect.globalOptions.__eclipseExplicitDirect, true);
  assert.equal(dashboardDirect.options.proxy, undefined);

  assert.throws(
    () => evaluate({ appState }, {}),
    /Messenger proxy is required/
  );

  const explicitEnvDirect = evaluate({ appState }, {}, "direct");
  assert.equal(explicitEnvDirect.globalOptions.__eclipseExplicitDirect, true);
  assert.equal(explicitEnvDirect.options.proxy, undefined);

  assert.throws(
    () => evaluate({ invalid: true }, { proxy: "http://proxy.example:8080" }),
    /appState array/
  );

  console.log(JSON.stringify({
    result: "passed",
    currentAppStateObjectAccepted: true,
    proxyModeRequiresUrl: true,
    dashboardNullMeansExplicitDirect: true,
    envDirectOverrideSupported: true,
    malformedLoginInputRejected: true,
    loginInvoked: false,
    networkOpened: false
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error("[legacy-login-adapter-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
}
