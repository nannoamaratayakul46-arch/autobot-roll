"use strict";

// Prototype-only patch for the exact ws3-fca@2.0.1 tarball in the isolated
// probe directory. Never target the production node_modules tree.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PROBE_DIR ||
  path.join(__dirname, ".install", "package")
);
const projectRoot = path.resolve(__dirname, "..", "..");

function read(relative) {
  return fs.readFileSync(path.join(packageRoot, relative), "utf8");
}

function replaceExactly(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) {
    throw new Error("[legacy-fca-patch] Expected exactly one " + label + " seam; found " + count + ".");
  }
  return source.replace(before, after);
}

function write(relative, source) {
  new vm.Script(source, { filename: relative });
  fs.writeFileSync(path.join(packageRoot, relative), source, "utf8");
}

const metadata = JSON.parse(read("package.json"));
if (metadata.name !== "ws3-fca" || metadata.version !== "2.0.1") {
  throw new Error("[legacy-fca-patch] Refusing package " + metadata.name + "@" + metadata.version + "; exact 2.0.1 is required.");
}
if (!fs.existsSync(path.join(projectRoot, "messengerProxyUsage.js"))) {
  throw new Error("[legacy-fca-patch] Root messengerProxyUsage.js is unavailable; refusing an unmetered patch.");
}

const marker = "ECLIPSE_WS3_FCA_LEGACY_FAIL_CLOSED_PROXY_V1";
let indexSource = read("index.js");
if (!indexSource.includes(marker)) {
  const loginOptions = [
    "  if (typeof options === \"function\") {",
    "    callback = options;",
    "    options = {};",
    "  }"
  ].join("\n");
  const guardedLoginOptions = loginOptions + "\n" + [
    "  // " + marker,
    "  if (cookie && typeof cookie === \"object\" && !Array.isArray(cookie)) {",
    "    if (!Array.isArray(cookie.appState)) throw new TypeError(\"Legacy Messenger login requires an appState array.\");",
    "    cookie = cookie.appState;",
    "  }",
    "  options = options || {};",
    "  const eclipseExplicitDirectMode = (Object.prototype.hasOwnProperty.call(options, \"proxy\") && options.proxy === null) || process.env.ECLIPSE_MESSENGER_PROXY_MODE === \"direct\";",
    "  globalOptions.__eclipseExplicitDirect = eclipseExplicitDirectMode;",
    "  if (eclipseExplicitDirectMode) {",
    "    // A null proxy from getMessengerProxyUrl() means the dashboard explicitly selected direct mode.",
    "    options = { ...options, proxy: undefined };",
    "  } else if (typeof options.proxy !== \"string\" || !options.proxy.trim()) {",
    "    throw new Error(\"Messenger proxy is required; refusing an implicit direct-network fallback.\");",
    "  }"
  ].join("\n");
  indexSource = replaceExactly(indexSource, loginOptions, guardedLoginOptions, "login options normalization");

  const oldProxyHandler = [
    "    proxy: (value) => {",
    "      if (typeof value !== \"string\") {",
    "        delete globalOptions.proxy;",
    "        utils.setProxy();",
    "      } else {",
    "        globalOptions.proxy = value;",
    "        utils.setProxy(value);",
    "      }",
    "    },"
  ].join("\n");
  const newProxyHandler = [
    "    proxy: (value) => {",
    "      if (typeof value !== \"string\" || !value.trim()) {",
    "        if (globalOptions.__eclipseExplicitDirect !== true && process.env.ECLIPSE_MESSENGER_PROXY_MODE !== \"direct\") {",
    "          throw new Error(\"Messenger proxy is required; refusing an implicit direct-network fallback.\");",
    "        }",
    "        delete globalOptions.proxy;",
    "        utils.setProxy(undefined, globalOptions.__eclipseExplicitDirect === true);",
    "      } else {",
    "        utils.setProxy(value);",
    "        globalOptions.proxy = value;",
    "      }",
    "    },"
  ].join("\n");
  indexSource = replaceExactly(indexSource, oldProxyHandler, newProxyHandler, "proxy option handler");

  const legacySendSource = read("src/sendMessage.js");
  if (
    !legacySendSource.includes("function sendMessage(msg, threadID, callback, replyToMessage, isGroup)") ||
    !legacySendSource.includes("if (!callback)") ||
    !legacySendSource.includes("return returnPromise;") ||
    !legacySendSource.includes("sendContent(form, threadID, !isGroup, messageAndOTID, callback);")
  ) {
    throw new Error("[legacy-fca-patch] The verified callback/Promise send contract changed; refusing to install the send adapter.");
  }
  const addMemberSource = read("src/addUserToGroup.js");
  const removeMemberSource = read("src/removeUserFromGroup.js");
  const adminSource = read("src/changeAdminStatus.js");
  if (
    !addMemberSource.includes("function addUserToGroup(userID, threadID, callback)") ||
    !addMemberSource.includes("return returnPromise;") ||
    !removeMemberSource.includes("function removeUserFromGroup(userID, threadID, callback)") ||
    !removeMemberSource.includes("return returnPromise;") ||
    !adminSource.includes("function changeAdminStatus(threadID, adminIDs, adminStatus, callback)") ||
    !adminSource.includes("return returnPromise;")
  ) {
    throw new Error("[legacy-fca-patch] Legacy group operation signatures changed; refusing the group adapter.");
  }
  const oldApiRegistration = "    api.addFunctions(`${__dirname}/src`);\n    api.listen = api.listenMqtt;";
  const newApiRegistration = [
    "    api.addFunctions(`${__dirname}/src`);",
    "    // ECLIPSE_WS3_FCA_LEGACY_GROUP_ADAPTERS_V1",
    "    if (typeof api.gcmember !== \"function\" && typeof api.addUserToGroup === \"function\" && typeof api.removeUserFromGroup === \"function\") {",
    "      api.gcmember = async function eclipseLegacyGroupMemberAdapter(action, userIDs, threadID) {",
    "        const normalizedAction = String(action || \"\").toLowerCase();",
    "        if (normalizedAction !== \"add\" && normalizedAction !== \"remove\") throw new TypeError(\"Group membership action must be add or remove.\");",
    "        const ids = Array.isArray(userIDs) ? userIDs : [userIDs];",
    "        if (!ids.length || ids.some(id => id == null || String(id).trim() === \"\")) throw new TypeError(\"At least one valid group member ID is required.\");",
    "        const method = normalizedAction === \"add\" ? api.addUserToGroup : api.removeUserFromGroup;",
    "        const results = [];",
    "        for (const id of ids) results.push(await method.call(api, String(id), String(threadID)));",
    "        return { action: normalizedAction, userIDs: ids.map(String), threadID: String(threadID), results };",
    "      };",
    "    }",
    "    if (typeof api.gcrule !== \"function\" && typeof api.changeAdminStatus === \"function\") {",
    "      api.gcrule = function eclipseLegacyGroupAdminAdapter(rule, userID, threadID) {",
    "        const normalizedRule = String(rule || \"\").toLowerCase();",
    "        if (normalizedRule !== \"admin\" && normalizedRule !== \"unadmin\") throw new TypeError(\"Group-admin rule must be admin or unadmin.\");",
    "        return api.changeAdminStatus(String(threadID), [String(userID)], normalizedRule === \"admin\");",
    "      };",
    "    }",
    "    // ECLIPSE_WS3_FCA_LEGACY_SEND_ADAPTER_V1",
    "    const legacySendMessage = api.sendMessage;",
    "    if (typeof legacySendMessage !== \"function\") throw new Error(\"Legacy Messenger sendMessage API is unavailable.\");",
    "    api.sendMessage = function eclipseLegacyPromiseSendAdapter(message, threadID, replyToMessageID, isSingleUser) {",
    "      const legacyIsGroup = typeof isSingleUser === \"boolean\" ? !isSingleUser : undefined;",
    "      return legacySendMessage.call(api, message, threadID, undefined, replyToMessageID, legacyIsGroup);",
    "    };",
    "    api.listen = api.listenMqtt;"
  ].join("\n");
  indexSource = replaceExactly(indexSource, oldApiRegistration, newApiRegistration, "legacy Promise send adapter seam");
  indexSource = indexSource.replace(
    "module.exports = {",
    "// " + marker + "\nmodule.exports = {"
  );
  write("index.js", indexSource);
}

let utilsSource = read("utils.js");
if (!utilsSource.includes(marker)) {
  const oldSetProxy = [
    "function setProxy(proxy) {",
    "  request = require(\"request\").defaults({",
    "    jar: true,",
    "    ...(proxy && {",
    "      proxy",
    "    })",
    "  });",
    "  return;",
    "}"
  ].join("\n");
  const newSetProxy = [
    "function setProxy(proxy, allowDirect) {",
    "  if (typeof proxy !== \"string\" || !proxy.trim()) {",
    "    if (allowDirect !== true && process.env.ECLIPSE_MESSENGER_PROXY_MODE !== \"direct\") {",
    "      throw new Error(\"Messenger proxy is required; refusing direct HTTP transport.\");",
    "    }",
    "    request = require(\"request\").defaults({ jar: true, proxy: false });",
    "    return;",
    "  }",
    "  const parsedProxy = new URL(proxy);",
    "  if (![\"http:\", \"https:\"].includes(parsedProxy.protocol) || !parsedProxy.hostname || !parsedProxy.port) {",
    "    throw new Error(\"Invalid HTTP(S) proxy URL for Messenger HTTP transport.\");",
    "  }",
    "  const eclipseProxyUsage = require(require(\"node:path\").join(process.cwd(), \"messengerProxyUsage.js\"));",
    "  if (!eclipseProxyUsage.isAllowed()) {",
    "    throw new Error(\"Messenger proxy usage meter is unavailable or blocked; refusing HTTP transport.\");",
    "  }",
    "  const proxyModulePaths = [process.env.LEGACY_FCA_RUNTIME_MODULES, process.cwd()].filter(Boolean);",
    "  const { HttpsProxyAgent } = require(require.resolve(\"https-proxy-agent\", { paths: proxyModulePaths }));",
    "  const agent = new HttpsProxyAgent(proxy, { keepAlive: true });",
    "  if (typeof agent.addRequest !== \"function\") throw new Error(\"Messenger HTTP proxy agent does not expose addRequest().\");",
    "  const originalAddRequest = agent.addRequest;",
    "  agent.addRequest = function eclipseTrackLegacyHttpSocket(req, options) {",
    "    req.once(\"socket\", socket => eclipseProxyUsage.trackSocket(socket));",
    "    return originalAddRequest.call(this, req, options);",
    "  };",
    "  request = require(\"request\").defaults({ jar: true, agent: eclipseProxyUsage.instrumentAgent(agent), proxy: false });",
    "  return;",
    "}"
  ].join("\n");
  utilsSource = replaceExactly(utilsSource, oldSetProxy, newSetProxy, "HTTP setProxy implementation");
  utilsSource = utilsSource.replace(
    "function getHeaders(url, options, ctx, customHeader) {",
    "// " + marker + "\nfunction getHeaders(url, options, ctx, customHeader) {"
  );
  write("utils.js", utilsSource);
}

let mqttSource = read("src/listenMqtt.js");
if (!mqttSource.includes(marker)) {
  mqttSource = replaceExactly(
    mqttSource,
    "var HttpsProxyAgent = require('https-proxy-agent');",
    "const proxyModulePaths = [process.env.LEGACY_FCA_RUNTIME_MODULES, process.cwd()].filter(Boolean);\n" +
      "const { HttpsProxyAgent } = require(require.resolve(\"https-proxy-agent\", { paths: proxyModulePaths }));\n" +
      "const eclipseProxyUsage = require(require(\"node:path\").join(process.cwd(), \"messengerProxyUsage.js\"));",
    "MQTT proxy-agent import"
  );
  const oldMqttProxy = [
    "  if (typeof ctx.globalOptions.proxy != \"undefined\") {",
    "    var agent = new HttpsProxyAgent(ctx.globalOptions.proxy);",
    "    options.wsOptions.agent = agent;",
    "  }"
  ].join("\n");
  const newMqttProxy = [
    "  // " + marker,
    "  if (typeof ctx.globalOptions.proxy === \"string\" && ctx.globalOptions.proxy.trim()) {",
    "    const parsedProxy = new URL(ctx.globalOptions.proxy);",
    "    if (![\"http:\", \"https:\"].includes(parsedProxy.protocol) || !parsedProxy.hostname || !parsedProxy.port) {",
    "      throw new Error(\"Invalid HTTP(S) proxy URL for Messenger MQTT transport.\");",
    "    }",
    "    if (!eclipseProxyUsage.isAllowed()) {",
    "      throw new Error(\"Messenger proxy usage meter is unavailable or blocked; refusing MQTT transport.\");",
    "    }",
    "    const agent = new HttpsProxyAgent(ctx.globalOptions.proxy, { keepAlive: true });",
    "    if (typeof agent.addRequest !== \"function\") throw new Error(\"Messenger MQTT proxy agent does not expose addRequest().\");",
    "    const originalAddRequest = agent.addRequest;",
    "    agent.addRequest = function eclipseTrackLegacyMqttSocket(req, requestOptions) {",
    "      req.once(\"socket\", socket => eclipseProxyUsage.trackSocket(socket));",
    "      return originalAddRequest.call(this, req, requestOptions);",
    "    };",
    "    options.wsOptions.agent = eclipseProxyUsage.instrumentAgent(agent);",
    "  } else if (ctx.globalOptions.__eclipseExplicitDirect !== true && process.env.ECLIPSE_MESSENGER_PROXY_MODE !== \"direct\") {",
    "    throw new Error(\"Messenger MQTT proxy is required; refusing direct WebSocket transport.\");",
    "  }"
  ].join("\n");
  mqttSource = replaceExactly(mqttSource, oldMqttProxy, newMqttProxy, "MQTT proxy guard");
  write("src/listenMqtt.js", mqttSource);
}

for (const relative of ["index.js", "utils.js", "src/listenMqtt.js"]) {
  const source = read(relative);
  if (!source.includes(marker)) throw new Error("[legacy-fca-patch] Missing patch marker in " + relative);
  new vm.Script(source, { filename: relative });
}

console.log(JSON.stringify({
  package: metadata.name,
  version: metadata.version,
  patchedFiles: ["index.js", "utils.js", "src/listenMqtt.js"],
  failClosedProxy: true,
  explicitDirectModeOnly: true,
  httpAndMqttAgentsMetered: true,
  loginInvoked: false,
  networkOpened: false
}, null, 2));
