"use strict";

const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");

const runtimeModules = path.resolve(
  process.env.LEGACY_FCA_RUNTIME_MODULES ||
  path.join(__dirname, ".install", "runtime", "node_modules")
);
const websocket = require(path.join(runtimeModules, "websocket-stream"));
const WebSocket = require(path.join(runtimeModules, "ws"));
const { HttpsProxyAgent } = require(path.join(runtimeModules, "https-proxy-agent"));
const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PACKAGE_DIR ||
  path.join(__dirname, ".install", "package")
);
const legacyListenMqtt = require(path.join(packageRoot, "src", "listenMqtt.js"));
if (typeof legacyListenMqtt !== "function") {
  throw new Error("Patched ws3-fca@2.0.1 listenMqtt export is unavailable.");
}
const usage = require(path.resolve(process.cwd(), "messengerProxyUsage.js"));

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

async function close(server) {
  await new Promise(resolve => server.close(() => resolve()));
}

async function main() {
  const db = {
    async query(sql) {
      if (/^\s*SELECT/i.test(sql)) return { rows: [] };
      return { rows: [] };
    }
  };
  await usage.initialize(db);

  let proxyConnects = 0;
  let messages = 0;
  const httpsServer = https.createServer({
    key: fs.readFileSync(process.env.LEGACY_FCA_TLS_KEY),
    cert: fs.readFileSync(process.env.LEGACY_FCA_TLS_CERT)
  });
  const wss = new WebSocket.Server({ server: httpsServer });
  wss.on("connection", socket => {
    socket.on("message", message => {
      messages++;
      if (message.toString() === "ping") socket.send("pong");
    });
  });
  const targetPort = await listen(httpsServer);

  const proxy = http.createServer();
  proxy.on("connect", (req, client, head) => {
    proxyConnects++;
    const [host, portText] = req.url.split(":");
    const upstream = net.connect(Number(portText), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  const proxyPort = await listen(proxy);

  const proxyUrl = "http://127.0.0.1:" + proxyPort;
  const targetUrl = "wss://127.0.0.1:" + targetPort;
  const agent = new HttpsProxyAgent(proxyUrl, { keepAlive: true });
  const originalAddRequest = agent.addRequest;
  agent.addRequest = function trackSmokeSocket(req, options) {
    req.once("socket", socket => usage.trackSocket(socket));
    return originalAddRequest.call(this, req, options);
  };
  usage.instrumentAgent(agent);

  try {
    const stream = websocket(targetUrl, {
      agent,
      rejectUnauthorized: false,
      handshakeTimeout: 5000
    });
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("WebSocket proxy smoke test timed out.")), 7000);
      stream.once("error", error => { clearTimeout(timeout); reject(error); });
      stream.once("connect", () => stream.write("ping"));
      stream.on("data", chunk => {
        if (chunk.toString() === "pong") {
          clearTimeout(timeout);
          resolve("pong");
        }
      });
    });
    usage.sampleSockets();
    const status = usage.getStatus();
    if (response !== "pong" || messages !== 1 || proxyConnects !== 1) {
      throw new Error("WebSocket did not complete one local CONNECT-proxied ping/pong exchange.");
    }
    if (status.used_bytes <= 0) {
      throw new Error("Instrumented WebSocket proxy socket did not contribute bytes to messengerProxyUsage.");
    }
    await usage.flushUsage();
    console.log(JSON.stringify({
      result: "passed",
      websocketStream: require(path.join(runtimeModules, "websocket-stream/package.json")).version,
      proxyAgent: require(path.join(runtimeModules, "https-proxy-agent/package.json")).version,
      proxyConnects,
      messages,
      accountedBytes: status.used_bytes,
      directFallbackUsed: false
    }, null, 2));
    stream.destroy();
  } finally {
    agent.destroy();
    wss.close();
    await close(proxy);
    await close(httpsServer);
  }
}

main().catch(error => {
  console.error("[legacy-mqtt-proxy-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
});
