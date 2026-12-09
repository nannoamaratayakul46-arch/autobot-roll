"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  initializePlatformRuntimeControl,
  registerMessengerRuntimeAdapter,
  getPlatformRuntimeStatus,
  setPlatformRuntimeEnabled,
  stopDiscordRuntimeForHostShutdown,
} = require("../platformRuntimeControl");
const { EVENT_PREFIX } = require("../discordRuntimeAdapter");

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.exitCode = null;
    this.killedWith = [];
  }
  kill(signal) {
    this.killedWith.push(signal);
    setImmediate(() => {
      this.exitCode = 0;
      this.emit("exit", 0, signal);
    });
    return true;
  }
}

test("Messenger and Discord runtime toggles remain independent in both directions", async () => {
  const oldToken = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const states = new Map([["messenger", false], ["discord", false]]);
  const store = {
    async getState(platform) { return { platform, enabled: states.get(platform) === true }; },
    async setEnabled(platform, enabled) {
      states.set(platform, enabled);
      return { platform, enabled };
    },
    async listStates() {
      return ["messenger", "discord"].map(platform => ({ platform, enabled: states.get(platform) === true }));
    },
  };
  const child = new FakeChild();
  await initializePlatformRuntimeControl({
    db: { async getPlatformRuntimeStore() { return store; } },
    logger: { info() {}, warn() {}, error() {} },
    adapterOptions: {
      spawn() {
        setImmediate(() => child.stdout.emit("data", Buffer.from(
          EVENT_PREFIX + JSON.stringify({ type: "ready", metrics: { gateway_connected: true, connection_state: "CONNECTED" } }) + "\n"
        )));
        return child;
      },
      startupTimeoutMs: 100,
      stopTimeoutMs: 100,
    },
  });

  const before = await getPlatformRuntimeStatus();
  assert.equal(before.messenger.state, "LEGACY_MANAGED");
  assert.equal(before.messenger.can_toggle, false);
  assert.equal(before.discord.state, "STOPPED");

  await assert.rejects(
    setPlatformRuntimeEnabled("messenger", false),
    /Messenger platform controls are not available/
  );
  assert.equal(states.get("messenger"), false);

  const started = await setPlatformRuntimeEnabled("discord", true);
  assert.equal(started.accepted, true);
  assert.equal(started.state, "STARTING", "the HTTP-facing call must return without waiting for gateway readiness");
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await getPlatformRuntimeStatus();
    if (current.discord.state === "RUNNING" || current.discord.state === "FAILED") break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(states.get("discord"), true);

  const after = await getPlatformRuntimeStatus();
  assert.equal(after.discord.healthy, true);
  assert.equal(after.discord.can_toggle, true);

  let messengerActive = false;
  let messengerStarts = 0;
  let messengerStops = 0;
  registerMessengerRuntimeAdapter({
    async start() {
      messengerActive = true;
      messengerStarts += 1;
      return {
        async health() { return messengerActive; },
        async stop() {
          if (!messengerActive) return;
          messengerActive = false;
          messengerStops += 1;
        },
      };
    },
    async stop() {
      if (!messengerActive) return;
      messengerActive = false;
      messengerStops += 1;
    },
    async health() { return messengerActive; },
  });

  const messengerStarted = await setPlatformRuntimeEnabled("messenger", true);
  assert.equal(messengerStarted.state, "RUNNING");
  assert.equal(messengerStarts, 1);
  assert.equal((await getPlatformRuntimeStatus()).messenger.can_toggle, true);

  const messengerStopped = await setPlatformRuntimeEnabled("messenger", false);
  assert.equal(messengerStopped.state, "STOPPED");
  assert.equal(messengerStops, 1);
  assert.equal(child.killedWith.length, 0, "stopping Messenger must not signal the Discord child");
  const discordAfterMessengerStop = await getPlatformRuntimeStatus();
  assert.equal(discordAfterMessengerStop.discord.state, "RUNNING");
  assert.equal(discordAfterMessengerStop.discord.desiredEnabled, true);
  assert.equal(states.get("discord"), true);

  const messengerReenabled = await setPlatformRuntimeEnabled("messenger", true);
  assert.equal(messengerReenabled.state, "RUNNING");

  const stopped = await setPlatformRuntimeEnabled("discord", false);
  assert.equal(stopped.state, "STOPPED");
  assert.equal(states.get("discord"), false);
  assert.equal(messengerActive, true, "stopping Discord must not stop the Messenger runtime");
  assert.equal(messengerStops, 1);

  const messengerStoppedAgain = await setPlatformRuntimeEnabled("messenger", false);
  assert.equal(messengerStoppedAgain.state, "STOPPED");
  assert.equal(messengerStops, 2);

  const messengerForShutdown = await setPlatformRuntimeEnabled("messenger", true);
  assert.equal(messengerForShutdown.state, "RUNNING");
  await stopDiscordRuntimeForHostShutdown();
  assert.equal(messengerActive, false, "host shutdown must stop Messenger resources");
  assert.equal(states.get("messenger"), true, "host shutdown must preserve the desired ON state for the next boot");
  if (oldToken === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = oldToken;
});
