"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const runtimeModules = path.resolve(
  process.env.LEGACY_FCA_RUNTIME_MODULES ||
  path.join(__dirname, ".install", "runtime", "node_modules")
);
const packagePath = path.join(runtimeModules, "ws3-fca");
const fca = require(packagePath);
const utils = require(path.join(packagePath, "utils.js"));

async function main() {
  assert.equal(typeof fca.login, "function", "patched package must export login");

  let missingProxyCallback = false;
  await assert.rejects(
    fca.login({ appState: [{ key: "c_user", value: "123" }] }, {}, () => {
      missingProxyCallback = true;
    }),
    /Messenger proxy is required/
  );
  assert.equal(missingProxyCallback, false, "missing proxy must fail before login callback/network");

  let meterCallback = false;
  await assert.rejects(
    fca.login(
      { appState: [{ key: "c_user", value: "123" }] },
      { proxy: "http://127.0.0.1:3128" },
      () => { meterCallback = true; }
    ),
    /usage meter is unavailable/
  );
  assert.equal(meterCallback, false, "unavailable meter must fail before login callback/network");

  const originalGet = utils.get;
  let getCalls = 0;
  let observedCookieNames = [];
  const stopBeforeNetwork = new Error("ECLIPSE_TEST_STOP_BEFORE_NETWORK");
  utils.get = async (url, jar) => {
    getCalls++;
    observedCookieNames = jar.getCookies("https://www.facebook.com").map(cookie => cookie.key || cookie.name);
    throw stopBeforeNetwork;
  };

  try {
    const appState = [
      { key: "c_user", value: "123456789" },
      { key: "xs", value: "test-session-cookie" }
    ];
    let invocation;
    let timeout;
    const callbackPromise = new Promise(resolve => {
      invocation = fca.login({ appState }, { proxy: null }, error => resolve(error));
      invocation.catch(() => {});
    });
    const callbackError = await Promise.race([
      callbackPromise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Legacy login callback did not settle.")), 5000);
      })
    ]).finally(() => clearTimeout(timeout));

    assert.equal(callbackError?.message, stopBeforeNetwork.message);
    assert.equal(getCalls, 1, "login should reach only the stubbed HTTP boundary");
    assert.ok(observedCookieNames.includes("c_user"));
    assert.ok(observedCookieNames.includes("xs"));
  } finally {
    utils.get = originalGet;
  }

  console.log(JSON.stringify({
    result: "passed",
    packageRequired: true,
    missingProxyFailsBeforeLogin: true,
    proxyMeterUnavailableFailsBeforeLogin: true,
    dashboardNullDirectModeAccepted: true,
    appStateCookiesLoaded: true,
    httpBoundaryStubbed: true,
    externalNetworkOpened: false,
    facebookLoginPerformed: false
  }, null, 2));
}

main().catch(error => {
  console.error("[legacy-package-login-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
});
