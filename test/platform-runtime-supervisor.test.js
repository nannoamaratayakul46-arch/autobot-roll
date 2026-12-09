"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformRuntimeSupervisor, RUNTIME_STATES } = require("../platformRuntimeSupervisor");

function makeStore(initial = {}) {
  const state = new Map(Object.entries(initial).map(([platform, enabled]) => [platform, enabled]));
  return {
    state,
    async getState(platform) { return { platform, enabled: state.get(platform) === true }; },
    async listStates() { return ["messenger", "discord"].map(platform => ({ platform, enabled: state.get(platform) === true })); },
    async setEnabled(platform, enabled) { state.set(platform, enabled); },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("platform runtimes start and stop independently", async () => {
  const store = makeStore();
  let messengerStarts = 0, discordStarts = 0, messengerStops = 0, discordStops = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: {
      messenger: { async start() { messengerStarts++; return { async stop() { messengerStops++; } }; }, async stop() {} },
      discord: { async start() { discordStarts++; return { async stop() { discordStops++; } }; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await supervisor.enable("messenger");
  await supervisor.enable("discord");
  await supervisor.disable("messenger");
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
  assert.deepEqual([messengerStarts, discordStarts, messengerStops, discordStops], [1, 1, 1, 0]);
});

test("concurrent enable requests do not start the same adapter twice", async () => {
  const gate = deferred();
  let starts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { messenger: { async start() { starts++; await gate.promise; return { async stop() {} }; }, async stop() {} } },
    logger: { error() {} },
  });
  const a = supervisor.enable("messenger");
  const b = supervisor.enable("messenger");
  await Promise.resolve();
  gate.resolve();
  await Promise.all([a, b]);
  assert.equal(starts, 1);
});

test("a platform start failure does not affect the other platform", async () => {
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      messenger: { async start() { throw new Error("messenger unavailable"); }, async stop() {} },
      discord: { async start() { return { async stop() {} }; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await assert.rejects(supervisor.enable("messenger"), /messenger unavailable/);
  await supervisor.enable("discord");
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.FAILED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
  assert.equal((await supervisor.getStatus("messenger")).desiredEnabled, true);
});

test("saved enabled platforms restore while missing/disabled platforms remain off", async () => {
  const store = makeStore({ discord: true });
  const starts = { messenger: 0, discord: 0 };
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: {
      messenger: { async start() { starts.messenger++; return {}; }, async stop() {} },
      discord: { async start() { starts.discord++; return {}; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await supervisor.restoreDesiredStates();
  assert.deepEqual(starts, { messenger: 0, discord: 1 });
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
});

test("health checks expose an unhealthy running adapter as DISCONNECTED", async () => {
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { discord: { async start() { return { async health() { return false; } }; }, async stop() {} } },
    logger: { error() {} },
  });
  await supervisor.enable("discord");
  const status = await supervisor.getStatus("discord");
  assert.equal(status.state, RUNTIME_STATES.DISCONNECTED);
  assert.equal(status.healthy, false);
});


test("adapters without an explicit stop operation are rejected before starting", async () => {
  let starts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { messenger: { async start() { starts++; return {}; } } },
    logger: { error() {} },
  });
  await assert.rejects(supervisor.enable("messenger"), /stop adapter is required/);
  assert.equal(starts, 0);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
});

test("unsupported platform names are rejected", async () => {
  const supervisor = createPlatformRuntimeSupervisor({ store: makeStore(), adapters: {}, logger: { error() {} } });
  await assert.rejects(supervisor.enable("telegram"), /Unsupported platform/);
});


test("a failed stop retains the old handle and cleans it before a retry starts", async () => {
  let starts = 0;
  let stops = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      messenger: {
        async start() {
          starts++;
          return {
            async stop() {
              stops++;
              if (stops === 1) throw new Error("listener still attached");
            },
          };
        },
        async stop() {},
      },
    },
    logger: { error() {} },
  });

  await supervisor.enable("messenger");
  await assert.rejects(supervisor.disable("messenger"), /listener still attached/);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.FAILED);

  await supervisor.enable("messenger");
  assert.deepEqual([starts, stops], [2, 2]);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.RUNNING);
});

test("queued disable waits for an in-flight start and then stops that instance", async () => {
  const gate = deferred();
  let starts = 0;
  let stops = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      messenger: {
        async start() {
          starts++;
          await gate.promise;
          return { async stop() { stops++; } };
        },
        async stop() {},
      },
    },
    logger: { error() {} },
  });

  const enabling = supervisor.enable("messenger");
  const disabling = supervisor.disable("messenger");
  await Promise.resolve();
  gate.resolve();
  await Promise.all([enabling, disabling]);

  assert.deepEqual([starts, stops], [1, 1]);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
  assert.equal((await supervisor.getStatus("messenger")).desiredEnabled, false);
});


test("a Messenger adapter can be registered after bootstrap without replacing Discord", async () => {
  const store = makeStore();
  let messengerStarts = 0;
  let discordStarts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: {
      discord: { async start() { discordStarts++; return { async stop() {} }; }, async stop() {} },
    },
    logger: { error() {} },
  });
  supervisor.registerAdapter("messenger", {
    async start() { messengerStarts++; return { async stop() {} }; },
    async stop() {},
  });
  await supervisor.enable("discord");
  await supervisor.enable("messenger");
  assert.deepEqual([messengerStarts, discordStarts], [1, 1]);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.RUNNING);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
});

test("requestEnable returns immediately while the platform handshake is still pending", async () => {
  const gate = deferred();
  let starts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      discord: {
        async start() {
          starts++;
          await gate.promise;
          return { async stop() {} };
        },
        async stop() {},
      },
    },
    logger: { error() {} },
  });

  const accepted = await supervisor.requestEnable("discord", "dashboard");
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.state, RUNTIME_STATES.STARTING);
  assert.equal(accepted.desiredEnabled, true);
  await new Promise(resolve => setImmediate(resolve));
  const starting = await supervisor.getStatus("discord");
  assert.equal(starting.state, RUNTIME_STATES.STARTING);
  assert.equal(starting.desiredEnabled, true);
  assert.equal(starts, 1);

  gate.resolve();
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await supervisor.getStatus("discord");
    if (current.state === RUNTIME_STATES.RUNNING) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
});


test("running runtime is exposed as DISCONNECTED when its gateway health check fails", async () => {
  let connected = true;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      discord: {
        async start() {
          return {
            async health() { return connected; },
            healthReason() { return "Discord gateway is disconnected."; },
            async stop() {},
          };
        },
        async stop() {},
      },
    },
    logger: { error() {} },
  });
  await supervisor.enable("discord");
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
  connected = false;
  const status = await supervisor.getStatus("discord");
  assert.equal(status.state, RUNTIME_STATES.DISCONNECTED);
  assert.equal(status.healthy, false);
  assert.equal(status.lastError, "Discord gateway is disconnected.");
});


test("explicit enable replaces an unhealthy disconnected child instead of returning a false RUNNING result", async () => {
  let connected = false;
  let starts = 0;
  let stops = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      discord: {
        async start() {
          starts++;
          connected = true;
          return {
            async health() { return connected; },
            async stop() { connected = false; stops++; },
          };
        },
        async stop() {},
      },
    },
    logger: { error() {}, warn() {} },
  });
  await supervisor.enable("discord");
  connected = false;
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.DISCONNECTED);
  const accepted = await supervisor.requestEnable("discord", "dashboard");
  assert.equal(accepted.accepted, true);
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await supervisor.getStatus("discord")).healthy) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(starts, 2);
  assert.equal(stops, 1);
  assert.equal((await supervisor.getStatus("discord")).healthy, true);
});
