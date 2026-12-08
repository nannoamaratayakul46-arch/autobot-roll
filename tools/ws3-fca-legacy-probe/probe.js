"use strict";

// Static-only inspection of ws3-fca@2.0.1. This script deliberately does not
// require the package, call login(), open sockets, or use a Facebook session.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PROBE_DIR ||
  path.join(__dirname, ".install", "package")
);


function extractBraceBlock(source, anchorPattern) {
  const match = anchorPattern.exec(source);
  if (!match) return null;
  const bodyMarker = source.indexOf(") {", match.index + match[0].length);
  if (bodyMarker < 0) return null;
  const open = bodyMarker + 2;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let escaped = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) { if (ch === "\n") lineComment = false; continue; }
    if (blockComment) { if (ch === "*" && next === "/") { blockComment = false; i++; } continue; }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") { lineComment = true; i++; continue; }
    if (ch === "/" && next === "*") { blockComment = true; i++; continue; }
    if (ch === "'" || ch === '"' || ch === "\`") { quote = ch; continue; }
    if (ch === "{") depth++;
    if (ch === "}" && --depth === 0) return source.slice(match.index, i + 1);
  }
  return null;
}

function fail(message) {
  console.error("[legacy-fca-probe] " + message);
  process.exitCode = 1;
}

function walk(directory, files = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(fullPath, files);
    else if (/\.(?:cjs|js)$/i.test(entry.name)) files.push(fullPath);
  }
  return files;
}

if (!fs.existsSync(packageRoot)) {
  fail("Isolated ws3-fca package was not installed at " + packageRoot);
} else {
  const packageJsonPath = path.join(packageRoot, "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    fail("Installed package has no package.json.");
  } else {
    const metadata = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    if (metadata.name !== "ws3-fca" || metadata.version !== "2.0.1") {
      fail("Expected ws3-fca@2.0.1; found " + metadata.name + "@" + metadata.version + ".");
    }

    const declaredEntry = path.resolve(packageRoot, metadata.main || "index.js");
    const candidates = [
      declaredEntry,
      declaredEntry + ".js",
      declaredEntry + ".cjs",
      path.join(declaredEntry, "index.js")
    ];
    const resolvedEntry = candidates.find(candidate =>
      candidate.startsWith(packageRoot + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    );
    const entry = resolvedEntry || declaredEntry;
    if (!resolvedEntry) {
      fail("Package main entry is missing or escapes the isolated package directory.");
    }

    const files = walk(packageRoot);
    const findings = {
      package: metadata.name,
      version: metadata.version,
      main: path.relative(packageRoot, entry),
      javascriptFiles: files.length,
      syntaxErrors: [],
      apiMarkers: [],
      proxyMarkers: [],
      transportMarkers: [],
      transportEvidence: [],
      sourceSections: [],
      sourceWindows: [],
      transportImports: [],
      legacyProxyPatch: { loginGuard: false, loginInputAdapter: false, explicitDirectMode: false, httpGuard: false, mqttGuard: false, httpMeter: false, mqttMeter: false, sendAdapter: false, groupMemberAdapter: false, groupAdminAdapter: false },
      functionSignatures: [],
      staticOnly: true,
      loginInvoked: false,
      networkOpened: false
    };

    const apiPatterns = [
      ["login", /\blogin\b/i],
      ["sendMessage", /\bsendMessage\b/],
      ["sendMessageMqtt", /\bsendMessageMqtt\b/],
      ["listenMqtt", /\blistenMqtt\b/],
      ["stopListenMqtt", /\bstopListenMqtt\b/],
      ["setTitle", /\bsetTitle\b/],
      ["changeNickname", /\bchangeNickname\b/],
      ["changeGroupImage", /\bchangeGroupImage\b/],
      ["addUserToGroup", /\baddUserToGroup\b/],
      ["removeUserFromGroup", /\bremoveUserFromGroup\b/]
    ];
    const transportPatterns = [
      ["axios", /axios/i],
      ["http", /require\s*\(\s*["']http["']\s*\)|from\s*["']http["']/i],
      ["https", /require\s*\(\s*["']https["']\s*\)|from\s*["']https["']/i],
      ["mqtt", /mqtt/i],
      ["websocket", /websocket|new\s+WebSocket|createConnection/i]
    ];

    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const relative = path.relative(packageRoot, file);
      if (relative === "index.js") {
        findings.legacyProxyPatch.loginGuard =
          source.includes("ECLIPSE_WS3_FCA_LEGACY_FAIL_CLOSED_PROXY_V1") &&
          source.includes("typeof options.proxy !== \"string\" || !options.proxy.trim()");
        findings.legacyProxyPatch.explicitDirectMode =
          source.includes("options.proxy === null") &&
          source.includes("globalOptions.__eclipseExplicitDirect = eclipseExplicitDirectMode");
        findings.legacyProxyPatch.loginInputAdapter =
          source.includes("Array.isArray(cookie.appState)") &&
          source.includes("cookie = cookie.appState");
        findings.legacyProxyPatch.sendAdapter =
          source.includes("ECLIPSE_WS3_FCA_LEGACY_SEND_ADAPTER_V1") &&
          source.includes("legacySendMessage.call(api, message, threadID, undefined, replyToMessageID, legacyIsGroup)") &&
          source.includes("typeof isSingleUser === \"boolean\" ? !isSingleUser : undefined");
        findings.legacyProxyPatch.groupMemberAdapter =
          source.includes("ECLIPSE_WS3_FCA_LEGACY_GROUP_ADAPTERS_V1") &&
          source.includes("api.gcmember = async function eclipseLegacyGroupMemberAdapter") &&
          source.includes("api.addUserToGroup") &&
          source.includes("api.removeUserFromGroup");
        findings.legacyProxyPatch.groupAdminAdapter =
          source.includes("api.gcrule = function eclipseLegacyGroupAdminAdapter") &&
          source.includes("api.changeAdminStatus(String(threadID), [String(userID)], normalizedRule === \"admin\")");
      }
      if (relative === "utils.js") {
        findings.legacyProxyPatch.httpGuard =
          source.includes("Messenger proxy is required; refusing direct HTTP transport.") &&
          source.includes("allowDirect !== true") &&
          source.includes("proxy: false");
        findings.legacyProxyPatch.httpMeter =
          source.includes("eclipseProxyUsage.isAllowed()") &&
          source.includes("eclipseProxyUsage.instrumentAgent(agent)") &&
          source.includes("eclipseProxyUsage.trackSocket(socket)");
      }
      if (relative === path.join("src", "listenMqtt.js")) {
        findings.legacyProxyPatch.mqttGuard =
          source.includes("Messenger MQTT proxy is required; refusing direct WebSocket transport.") &&
          source.includes("ctx.globalOptions.__eclipseExplicitDirect !== true");
        findings.legacyProxyPatch.mqttMeter =
          source.includes("eclipseProxyUsage.isAllowed()") &&
          source.includes("eclipseProxyUsage.instrumentAgent(agent)") &&
          source.includes("eclipseProxyUsage.trackSocket(socket)");
      }
      try {
        new vm.Script(source, { filename: relative });
      } catch (error) {
        findings.syntaxErrors.push({ file: relative, message: String(error.message).slice(0, 240) });
      }

      for (const [name, pattern] of apiPatterns) {
        if (pattern.test(source) && !findings.apiMarkers.includes(name)) findings.apiMarkers.push(name);
      }
      const signaturePattern = /^\s*(?:(?:async\s+)?function\s+(?:login|loginHelper|sendMessage|sendMessageMqtt|listenMqtt|setOptions|setTitle|changeNickname|changeGroupImage|addUserToGroup|removeUserFromGroup)\s*\([^\n]*|(?:const|let|var)\s+(?:login|sendMessage|sendMessageMqtt|listenMqtt)\s*=\s*(?:async\s*)?\([^\n]*)/gim;
      for (const match of source.matchAll(signaturePattern)) {
        findings.functionSignatures.push({ file: relative, signature: match[0].trim().slice(0, 240) });
        if (findings.functionSignatures.length >= 60) break;
      }
      if (/proxy/i.test(source)) {
        const lines = source.split(/\r?\n/);
        for (let index = 0; index < lines.length; index++) {
          if (/proxy/i.test(lines[index]) && findings.proxyMarkers.length < 80) {
            findings.proxyMarkers.push({ file: relative, line: index + 1, sample: lines[index].trim().slice(0, 180) });
          }
        }
      }
      for (const [name, pattern] of transportPatterns) {
        if (pattern.test(source) && !findings.transportMarkers.includes(name)) findings.transportMarkers.push(name);
      }
      const evidenceFiles = new Set([
        "index.js", "utils.js", "listenMqtt.js", "httpGet.js",
        "httpPost.js", "httpPostFormData.js", "sendMessage.js", "uploadAttachment.js"
      ]);
      const sourceAnchors = [
        ["login", /(?:async\s+)?function\s+login\s*\(/],
        ["setOptions", /(?:async\s+)?function\s+setOptions\s*\(/],
        ["loginHelper", /(?:async\s+)?function\s+loginHelper\s*\(/],
        ["sendMessage", /(?:async\s+)?function\s+sendMessage\s*\(/],
        ["sendMessageMqtt", /(?:async\s+)?function\s+sendMessageMqtt\s*\(/],
        ["setTitle", /(?:async\s+)?function\s+setTitle\s*\(/],
        ["changeNickname", /(?:async\s+)?function\s+changeNickname\s*\(/],
        ["changeGroupImage", /(?:async\s+)?function\s+changeGroupImage\s*\(/],
        ["addUserToGroup", /(?:async\s+)?function\s+addUserToGroup\s*\(/],
        ["removeUserFromGroup", /(?:async\s+)?function\s+removeUserFromGroup\s*\(/],
        ["changeAdminStatus", /(?:async\s+)?function\s+changeAdminStatus\s*\(/],
        ["setProxy", /(?:async\s+)?function\s+setProxy\s*\(/],
        ["listenMqtt", /(?:async\s+)?function\s+listenMqtt\s*\(/],
      ];
      for (const [label, pattern] of sourceAnchors) {
        const block = extractBraceBlock(source, pattern);
        if (block && findings.sourceSections.length < 40) {
          findings.sourceSections.push({ file: relative, label, source: block.slice(0, 14000) });
        }
      }
      if (/(?:require\s*\(|from\s+)["'](?:request|https?-proxy-agent|ws|websocket|mqtt|http|https)["']/.test(source)) {
        findings.transportImports.push({
          file: relative,
          lines: source.split(/\r?\n/).filter(line => /require\s*\(|from\s+/.test(line) && /request|proxy|\bws\b|websocket|mqtt|http|https/.test(line)).slice(0, 40)
        });
      }
      const windowPatterns = [
        ["setOptions", /function\s+setOptions\s*\(/],
        ["sendMessage", /function\s+sendMessage\s*\(/],
        ["sendMessageMqtt", /function\s+sendMessageMqtt\s*\(/],
        ["sendHelper", /function\s+send\s*\(/],
        ["setTitle", /function\s+setTitle\s*\(/],
        ["changeNickname", /function\s+changeNickname\s*\(/],
        ["changeGroupImage", /function\s+changeGroupImage\s*\(/],
        ["addUserToGroup", /function\s+addUserToGroup\s*\(/],
        ["removeUserFromGroup", /function\s+removeUserFromGroup\s*\(/],
        ["changeAdminStatus", /function\s+changeAdminStatus\s*\(/],
        ["requestCalls", /request\s*\(/],
        ["httpGet", /function\s+get\s*\(/],
        ["httpPost", /function\s+post\s*\(/],
        ["proxySetup", /setProxy\s*\(/],
        ["mqttAgent", /HttpsProxyAgent|wsOptions\.agent/]
      ];
      for (const [label, pattern] of windowPatterns) {
        const match = pattern.exec(source);
        if (match && findings.sourceWindows.length < 30) {
          const before = source.slice(0, match.index);
          const line = before.split(/\r?\n/).length;
          const lines = source.split(/\r?\n/);
          findings.sourceWindows.push({
            file: relative,
            label,
            startLine: Math.max(1, line - 8),
            source: lines.slice(Math.max(0, line - 9), Math.min(lines.length, line + 65)).join("\n").slice(0, 12000)
          });
        }
      }
      if (evidenceFiles.has(path.basename(file))) {
        const lines = source.split(/\r?\n/);
        let fileEvidenceCount = 0;
        for (let index = 0; index < lines.length; index++) {
          if (/proxy|https?agent|axios|request\s*\(|setProxy|utils\.(?:get|post)|mqtt\.connect|websocket/i.test(lines[index])) {
            const start = Math.max(0, index - 2);
            const end = Math.min(lines.length, index + 3);
            findings.transportEvidence.push({
              file: relative,
              startLine: start + 1,
              context: lines.slice(start, end).map(line => line.slice(0, 220))
            });
            fileEvidenceCount++;
            if (fileEvidenceCount >= 8 || findings.transportEvidence.length >= 80) break;
          }
        }
      }
    }

    console.log(JSON.stringify(findings, null, 2));
    if (findings.syntaxErrors.length) fail("One or more legacy package source files failed syntax parsing.");
    if (!Object.values(findings.legacyProxyPatch).every(Boolean)) {
      fail("The isolated legacy proxy patch did not prove every login, HTTP, MQTT, and usage-meter guard.");
    }
    if (!findings.apiMarkers.includes("login")) fail("No login API marker was found in the package source.");
    if (!findings.apiMarkers.includes("sendMessage")) fail("No sendMessage API marker was found in the package source.");
    if (!findings.transportMarkers.includes("mqtt") && !findings.transportMarkers.includes("websocket")) {
      fail("Could not identify the legacy realtime transport implementation.");
    }
  }
}
