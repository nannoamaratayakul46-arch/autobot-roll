"use strict";

const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const runtimeModules = path.resolve(
  process.env.LEGACY_FCA_RUNTIME_MODULES ||
  path.join(__dirname, ".install", "runtime", "node_modules")
);
const request = require(path.join(runtimeModules, "request"));
const { HttpsProxyAgent } = require(path.join(runtimeModules, "https-proxy-agent"));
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
  let targetRequests = 0;
  const target = http.createServer((req, res) => {
    targetRequests++;
    res.writeHead(200, { "content-length": "2", "connection": "keep-alive" });
    setTimeout(() => res.end("ok"), 300);
  });
  const targetPort = await listen(target);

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
  const targetUrl = "http://127.0.0.1:" + targetPort + "/probe";
  const agent = new HttpsProxyAgent(proxyUrl, { keepAlive: true });
  let socketEvents = 0;
  let trackedSocket = null;
  let callbackCalls = 0;
  const originalCallback = agent.callback;
  if (typeof originalCallback === "function") {
    agent.callback = function smokeCallback(...args) {
      callbackCalls++;
      return originalCallback.apply(this, args);
    };
  }
  const originalAddRequest = agent.addRequest;
  agent.addRequest = function trackSmokeSocket(req, options) {
    addRequestCalls++;
    req.once("socket", socket => { socketEvents++; trackedSocket = socket; usage.trackSocket(socket); });
    return originalAddRequest.call(this, req, options);
  };
  let addRequestCalls = 0;
  usage.instrumentAgent(agent);
  const client = request.defaults({ agent, proxy: false });

  try {
    const responsePromise = new Promise((resolve, reject) => {
      client.get(targetUrl, { timeout: 5000, headers: { connection: "keep-alive" } }, (error, res, body) => {
        if (error) return reject(error);
        resolve({ statusCode: res.statusCode, body });
      });
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    const socketBeforeSample = trackedSocket && {
      destroyed: trackedSocket.destroyed,
      bytesRead: trackedSocket.bytesRead,
      bytesWritten: trackedSocket.bytesWritten,
      constructor: trackedSocket.constructor?.name
    };
    usage.sampleSockets();
    const response = await responsePromise;
    usage.sampleSockets();
    const status = usage.getStatus();

    if (response.statusCode !== 200 || response.body !== "ok") {
      throw new Error("HTTP proxy smoke test returned an unexpected response.");
    }
    if (proxyConnects !== 1 || targetRequests !== 1) {
      throw new Error("HTTP request did not traverse exactly one local CONNECT proxy.");
    }
    if (status.used_bytes <= 0) {
      throw new Error("Instrumented proxy socket did not contribute bytes to messengerProxyUsage. " +
        JSON.stringify({ proxyConnects, targetRequests, socketEvents, callbackCalls, addRequestCalls, socketBeforeSample, socketAfterSample: trackedSocket && { destroyed: trackedSocket.destroyed, bytesRead: trackedSocket.bytesRead, bytesWritten: trackedSocket.bytesWritten }, status }));
    }

    await usage.flushUsage();
    console.log(JSON.stringify({
      result: "passed",
      requestLibrary: require(path.join(runtimeModules, "request/package.json")).version,
      proxyAgent: require(path.join(runtimeModules, "https-proxy-agent/package.json")).version,
      proxyConnects,
      targetRequests,
      accountedBytes: status.used_bytes,
      directFallbackUsed: false
    }, null, 2));
  } finally {
    agent.destroy();
    await close(proxy);
    await close(target);
  }
}

main().catch(error => {
  console.error("[legacy-http-proxy-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
});
