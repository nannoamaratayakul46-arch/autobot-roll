"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PROBE_DIR ||
  path.join(__dirname, ".install", "package")
);
const indexSource = fs.readFileSync(path.join(packageRoot, "index.js"), "utf8");
const startMarker = "    // ECLIPSE_WS3_FCA_LEGACY_GROUP_ADAPTERS_V1";
const endMarker = "    api.listen = api.listenMqtt;";
const start = indexSource.indexOf(startMarker);
const end = indexSource.indexOf(endMarker, start);
if (start < 0 || end < 0) throw new Error("Patched legacy API adapter block was not found.");

const calls = [];
const api = {
  addUserToGroup: async (userID, threadID) => {
    calls.push(["add", userID, threadID]);
    return { userID, threadID };
  },
  removeUserFromGroup: async (userID, threadID) => {
    calls.push(["remove", userID, threadID]);
    return { userID, threadID };
  },
  changeAdminStatus: async (threadID, adminIDs, enabled) => {
    calls.push(["admin", threadID, adminIDs, enabled]);
    return { threadID, adminIDs, enabled };
  },
  sendMessage(message, threadID, callback, replyToMessage, isGroup) {
    calls.push(["send", message, threadID, callback, replyToMessage, isGroup]);
    if (callback) return callback(null, { messageID: "legacy-callback" });
    return Promise.resolve({ messageID: "legacy-promise" });
  },
  listenMqtt() {}
};

vm.runInNewContext(indexSource.slice(start, end), { api }, { filename: "legacy-api-adapters.js" });

async function main() {
  const send = await api.sendMessage("hello", "123456789", "reply-id", true);
  assert.equal(send.messageID, "legacy-promise");
  assert.deepEqual(calls.find(call => call[0] === "send"), [
    "send", "hello", "123456789", undefined, "reply-id", false
  ]);

  const added = await api.gcmember("add", ["101", "202"], "group-1");
  assert.equal(added.results.length, 2);
  assert.deepEqual(calls.filter(call => call[0] === "add"), [
    ["add", "101", "group-1"],
    ["add", "202", "group-1"]
  ]);

  await api.gcmember("remove", ["202"], "group-1");
  await api.gcrule("admin", "101", "group-1");
  await api.gcrule("unadmin", "101", "group-1");

  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(call => call[0] === "admin"))), [
    ["admin", "group-1", ["101"], true],
    ["admin", "group-1", ["101"], false]
  ]);

  await assert.rejects(api.gcmember("invalid", ["101"], "group-1"), /add or remove/);
  await assert.rejects(api.gcrule("invalid", "101", "group-1"), /admin or unadmin/);

  console.log(JSON.stringify({
    result: "passed",
    sendPromiseAdapter: true,
    privateGroupFlagMapped: true,
    groupMemberAddRemoveSequential: true,
    groupAdminPromoteDemoteMapped: true,
    networkOpened: false,
    loginInvoked: false
  }, null, 2));
}

main().catch(error => {
  console.error("[legacy-api-adapter-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
});
