"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const packageRoot = path.resolve(
  process.env.LEGACY_FCA_PACKAGE_DIR ||
  path.join(__dirname, ".install", "package")
);
const utils = require(path.join(packageRoot, "utils.js"));
const requestLibrary = require(path.join(packageRoot, "node_modules", "request"));
const cookieJar = requestLibrary.jar();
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

async function withTimeout(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(label + " timed out.")),
          12000
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  for (const method of ["setProxy", "get", "post", "postFormData", "cleanGet"]) {
    assert.equal(typeof utils[method], "function", "legacy utils must export " + method);
  }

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
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/plain", "connection": "close" });
      res.end("ok");
    });
  });
  const targetPort = await listen(target);

  const proxySockets = new Set();
  const proxy = http.createServer();
  proxy.on("connect", (req, client, head) => {
    proxyConnects++;
    proxySockets.add(client);
    client.once("close", () => proxySockets.delete(client));
    const separator = req.url.lastIndexOf(":");
    const host = req.url.slice(0, separator);
    const port = Number(req.url.slice(separator + 1));
    const upstream = net.connect(port, host, () => {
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
  try {
    utils.setProxy(proxyUrl);

    console.log("[legacy-http-proxy-smoke] Testing utils.get");
    const getResponse = await withTimeout(
      utils.get(targetUrl, cookieJar, { source: "get" }, {}, {}),
      "utils.get"
    );

    console.log("[legacy-http-proxy-smoke] Testing utils.post");
    const postResponse = await withTimeout(
      utils.post(targetUrl, cookieJar, { source: "post" }, {}, {}),
      "utils.post"
    );

    console.log("[legacy-http-proxy-smoke] Testing utils.postFormData");
    const uploadResponse = await withTimeout(
      utils.postFormData(
        targetUrl,
        cookieJar,
        { file: { value: Buffer.from("legacy-upload-smoke"), options: { filename: "probe.txt" } } },
        {},
        {},
        {}
      ),
      "utils.postFormData"
    );

    console.log("[legacy-http-proxy-smoke] Testing utils.cleanGet");
    const cleanGetResponse = await withTimeout(
      utils.cleanGet(targetUrl),
      "utils.cleanGet"
    );

    for (const [name, response] of [
      ["GET", getResponse],
      ["POST", postResponse],
      ["multipart upload", uploadResponse],
      ["clean GET", cleanGetResponse]
    ]) {
      assert.equal(response.statusCode, 200, name + " must return HTTP 200");
      assert.equal(response.body, "ok", name + " must return the target response");
    }

    usage.sampleSockets();
    const status = usage.getStatus();
    assert.equal(targetRequests, 4, "all four legacy HTTP helper calls must reach the local target");
    assert.equal(proxyConnects, 4, "all four legacy HTTP helper calls must traverse CONNECT proxy");
    assert.ok(status.used_bytes > 0, "actual legacy utils sockets must be counted by messengerProxyUsage");

    await usage.flushUsage();
    console.log(JSON.stringify({
      result: "passed",
      package: require(path.join(packageRoot, "package.json")).name,
      version: require(path.join(packageRoot, "package.json")).version,
      exercisedLegacyHelpers: ["get", "post", "postFormData", "cleanGet"],
      proxyConnects,
      targetRequests,
      accountedBytes: status.used_bytes,
      directFallbackUsed: false,
      packageUtilsExercised: true
    }, null, 2));
  } finally {
    console.log("[legacy-http-proxy-smoke] proxyConnects=" + proxyConnects + " targetRequests=" + targetRequests);
    for (const socket of proxySockets) socket.destroy();
    proxy.closeAllConnections?.();
    target.closeAllConnections?.();
    await close(proxy);
    await close(target);
  }
}

main().catch(error => {
  console.error("[legacy-http-proxy-smoke] " + (error.stack || error.message));
  process.exitCode = 1;
});
