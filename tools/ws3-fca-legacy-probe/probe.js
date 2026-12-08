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
      try {
        new vm.Script(source, { filename: relative });
      } catch (error) {
        findings.syntaxErrors.push({ file: relative, message: String(error.message).slice(0, 240) });
      }

      for (const [name, pattern] of apiPatterns) {
        if (pattern.test(source) && !findings.apiMarkers.includes(name)) findings.apiMarkers.push(name);
      }
      const signaturePattern = /^\\s*(?:(?:async\\s+)?function\\s+(?:login|loginHelper|sendMessage|sendMessageMqtt|listenMqtt|setOptions|setTitle|changeNickname|changeGroupImage|addUserToGroup|removeUserFromGroup)\\s*\\([^\\n]*|(?:const|let|var)\\s+(?:login|sendMessage|sendMessageMqtt|listenMqtt)\\s*=\\s*(?:async\\s*)?\\([^\\n]*)/gim;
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
    if (!findings.apiMarkers.includes("login")) fail("No login API marker was found in the package source.");
    if (!findings.apiMarkers.includes("sendMessage")) fail("No sendMessage API marker was found in the package source.");
    if (!findings.transportMarkers.includes("mqtt") && !findings.transportMarkers.includes("websocket")) {
      fail("Could not identify the legacy realtime transport implementation.");
    }
  }
}
