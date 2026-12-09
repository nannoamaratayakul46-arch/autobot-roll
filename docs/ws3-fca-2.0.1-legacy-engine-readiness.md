# ws3-fca 2.0.1 legacy-engine readiness

Status: **blocked from runtime selection**. The production dependency remains pinned to `ws3-fca@3.5.2`.

This document is the acceptance gate for evaluating the historical 2.0.1 engine. It is deliberately not a runtime selector: adding a selector before these checks pass could start a Messenger session that cannot use the current network safeguards or bot feature adapters.

## Verified version differences

| Surface | Historical 2.0.1 behavior | Current 3.5.2 integration | Required work |
|---|---|---|---|
| Login credentials | The historical bot expects the app-state array directly in `login(input, options, callback)`. | Current code passes `{ appState: loginInput }` and observes both callback and Promise failure. | The isolated patch now unwraps the exact `{ appState }` shape; still test malformed/expired sessions and callback timing. |
| Proxy | The actual 2.0.1 tarball contains proxy hooks in `index.js`/`utils.js` and an `HttpsProxyAgent` path in `src/listenMqtt.js`. | Current login requires a verified proxy; HTTP and MQTT transports are patched to use the root pinned proxy agent and usage accounting. | **Unresolved:** the old package removes `globalOptions.proxy` and calls `utils.setProxy()` when the configured value is not a string; `utils.setProxy()` conditionally adds the `request` proxy option only when a proxy value exists. Its MQTT listener likewise creates an `HttpsProxyAgent` only when `ctx.globalOptions.proxy` is defined. Missing proxy configuration therefore has a direct-transport path. The old agents also do not use the bot’s `messengerProxyUsage` instrumentation. A strict fail-closed guard and complete byte-accounting bridge are required. |
| Message send | The 2.0.1 `sendMessage` signature is `sendMessage(message, threadID, callback, replyToMessage, isGroup)`. When no callback is supplied, its implementation creates and returns its own Promise. | Current adapter calls `sendMessage(message, threadID, replyToMessageID, isSingleUser)`. | The isolated patch now wraps the legacy signature, maps `isSingleUser` to the legacy `isGroup` flag, and uses the package Promise path. Still verify callback settlement, text/reply/attachment delivery, private/group routing, and Traffic Governor interaction. |
| Group operations | Historical package exposes `setTitle`, `changeNickname`, `changeGroupImage`, `addUserToGroup`, `removeUserFromGroup`, and `changeAdminStatus`, each with its own callback/Promise contract. | Current code uses `setTitle`, `changeNickname`, `gcmember`, and `gcrule` with verification. | The isolated patch supplies sequential `gcmember` and `gcrule` adapters using the legacy methods; controlled verification is still required for each action. |
| Listener lifecycle | Historical login/listener is callback-oriented. | Current runtime has one-listener, watchdog, reconnect and shutdown invariants. | Prove attach, stop, reconnect, duplicate prevention and cleanup under repeated failures. |
| Source patching | No current 3.5.2 source patch is applicable to the old package. | `postinstall` validates and patches the 3.5.2-specific `fb_dtsg` extraction and MQTT proxy seam. | Legacy must have a separate audited install path; never run the 3.5.2 patch against 2.0.1. |

## Compatibility test gate

The legacy engine must pass all applicable tests before it can be enabled:

1. **Package isolation**
   - Install 2.0.1 under an isolated package alias or isolated test workspace.
   - Assert the loaded package version and exported login function.
   - Assert that the production `ws3-fca` dependency and postinstall patch remain untouched.
2. **Login and session**
   - Verify the exact 2.0.1 credential shape and callback behavior.
   - Verify invalid, expired and rejected sessions do not trigger an unbounded retry loop.
   - Verify no session or cookie data is written to logs.
3. **Network containment**
   - Prove login HTTP, follow-up HTTP, uploads and MQTT WebSocket all use the configured proxy.
   - Prove a proxy failure blocks login and does not silently fall back to direct Render egress.
   - Verify usage accounting and bandwidth limits remain enforced.
4. **Delivery**
   - Verify text, reply, attachment, sticker and URL delivery in a controlled test account.
   - Verify private and group sends, callback error propagation, timeouts and exactly-once completion.
   - Record recipient-side delivery confirmation separately from local API acceptance.
5. **Feature compatibility**
   - Verify nickname updates, GC name set/lock, member add/remove, admin promote/demote and group photo changes.
   - Verify the full command/game/RPG call surface against the legacy API. Missing APIs must report unsupported rather than falsely succeeding.
6. **Runtime lifecycle**
   - Verify exactly one Messenger login and one MQTT listener.
   - Verify stop/restart, reconnect, watchdog recovery and cleanup.
   - Verify Discord and dashboard remain available when Messenger is stopped or fails.
7. **Performance comparison**
   - Run both versions against the same controlled account, network route, message payloads and test window.
   - Compare login success, reconnect frequency, median/p95 send latency, delivery confirmation, error rate, CPU and memory.
   - Do not infer that the older package is faster merely from its version number or historical use.

## Enablement policy

- Production default stays on 3.5.2.
- Only one Messenger engine may be active at a time.
- Engine changes require Messenger to be stopped and a controlled restart; no hot swap.
- Persisted selection must be validated at boot. Unknown or unavailable values fall back to 3.5.2 with an explicit warning.
- A failed legacy compatibility check must make the legacy option unavailable, not bypass proxy checks.
- No dashboard selector is exposed until the backend can enforce these rules.
- No merge or deployment is implied by this readiness document.

## Evidence sources

- Repository history: the 2.0.1 implementation passed the app-state array directly to `login`; the current 3.5.2 implementation uses the `{ appState }` credential object and current proxy guard.
- npm package release comparison: the 2.0.1 to 3.0.0 diff changes the documented proxy feature and messaging API surface. The direct 2.0.1 tarball probe is more specific: it confirms partial HTTP/MQTT proxy hooks already exist, but their conditional behavior is not fail-closed.
- Current repository compatibility audit: `docs/ws3-fca-3.5.2-compatibility.md` and `scripts/audit-ws3-fca-compat.js`.

This document records a test plan and known blockers; it does not claim the 2.0.1 package has passed any live authentication, proxy, delivery, command, or performance test.


## Current implementation findings (2026-12-08)

The current `main` source confirms that the blocker is active in the real runtime, not merely a theoretical version difference:

- `index.js` imports `login` directly from the production `ws3-fca` package.
- The login call passes the 3.5.2 credential object `{ appState: loginInput }` and always supplies `proxy: getMessengerProxyUrl()`.
- `messengerSendRouting.js` requires the standard send method to return a Promise and rejects a non-Promise result. That is incompatible with simply swapping in the historical callback-only send contract.
- `scripts/patch-ws3-fca.js` patches the installed package's MQTT WebSocket transport to use the application's pinned HTTPS proxy agent, instruments proxy usage, and refuses an implicit direct WebSocket fallback.
- The package lock also pins the production dependency to exactly `3.5.2`.

These seams are coupled: changing only the package version or adding a dashboard dropdown would not create a compatible engine. It could instead break login, bypass proxy accounting, or cause message sends to fail.

## Current decision

**Do not expose or enable `ws3-fca@2.0.1` on the current Render runtime yet.** The source audit confirms proxy support exists, but also confirms that proxy application is conditional: if the configured proxy value is missing or non-string, the HTTP `request` defaults omit the proxy option and the MQTT WebSocket is created without an `HttpsProxyAgent`. That is incompatible with the current deployment’s fail-closed requirement. The package’s HTTP and MQTT agents also are not integrated with the bot’s `messengerProxyUsage` byte accounting or hard-stop socket controls.

The safe next implementation step is an isolated compatibility patch prototype and test harness—not a production engine selector. It must make missing proxy configuration fatal, route every HTTP/upload and MQTT socket through controlled instrumented agents, preserve the 2 GB usage guard, adapt callback-to-Promise delivery, and verify the required feature API surface before any runtime wiring is considered. If complete proxy containment and byte accounting cannot be demonstrated without weakening existing controls, the legacy engine is not a supported option for this Render deployment.

The strengthened readiness tests assert the current package-lock pin, login credential/proxy seam, MQTT proxy guard, and Promise-based send contract. These are regression guards only; they do not substitute for the isolated runtime and recipient-side delivery tests above.


## Isolated package probe

A CI-only static probe now installs the exact `ws3-fca@2.0.1` release into `tools/ws3-fca-legacy-probe/.install`, outside the production dependency tree. The exact npm tarball is fetched with `npm pack --ignore-scripts` and extracted into the isolated probe directory; no dependency installation or lifecycle script is run. The probe:

- verifies the exact package name/version and resolves its declared entry point;
- parses package JavaScript source without requiring or executing the package;
- inventories login, send, listener, group-operation, proxy, HTTP, and MQTT/WebSocket source markers;
- reports proxy-related source locations for manual transport review;
- never calls `login()`, opens a socket, loads a Facebook session, or changes the root package manifest/lockfile.

This is a source/API reconnaissance step only. A clean static probe does **not** prove that proxy routing is safe, that callbacks deliver messages, or that the package is suitable for production. It is intentionally incapable of authenticating to Facebook. If the probe finds that the old release has no enforceable proxy seam, that is a no-go for the current Render deployment rather than a reason to bypass the 3.5.2 proxy controls.

The probe's CI workflow is `.github/workflows/ws3-fca-legacy-probe.yml`. The package tarball is inspected with lifecycle scripts disabled and only in the temporary probe directory. The first run passed: the exact 2.0.1 tarball contained 79 JavaScript files with no syntax errors. The expanded source report confirms `index.js` and `utils.js` configure HTTP proxying through the `request` package only when a proxy value exists, while `src/listenMqtt.js` attaches `HttpsProxyAgent` only when `globalOptions.proxy` is defined. This leaves a direct-transport path when the proxy is absent, and neither path is wired to the bot’s root proxy-usage instrumentation. The same inventory found legacy API markers for `setTitle`, `changeNickname`, `changeGroupImage`, `addUserToGroup`, and `removeUserFromGroup`; those names are useful mapping evidence, not proof of behavior or parity.

## Isolated fail-closed patch prototype (2026-12-08)

A CI-only prototype now applies a source-verified patch to the extracted 2.0.1 tarball under `.install/package`—never to the production dependency tree:

- Login unwraps the current runtime credential object `{ appState: [...] }` into the legacy array shape, then rejects a missing/blank proxy unless the current proxy controller explicitly returns `null` from `getMessengerProxyUrl()` (or the standalone `ECLIPSE_MESSENGER_PROXY_MODE=direct` override is set). In direct mode, stale proxy values are cleared rather than reused.
- After API functions are loaded, the legacy `sendMessage(message, threadID, callback, replyToMessage, isGroup)` is wrapped as the current Promise-style `sendMessage(message, threadID, replyToMessageID, isSingleUser)` contract. The wrapper relies on the old package's internal Promise behavior when its callback argument is omitted and inverts the private/group flag explicitly.
- The old package lacks the current `gcmember`/`gcrule` names, so the isolated patch adds adapters: `gcmember` sequentially calls `addUserToGroup`/`removeUserFromGroup`; `gcrule` maps `admin`/`unadmin` to `changeAdminStatus(threadID, [userID], boolean)`. The old `setTitle`, `changeNickname`, and `changeGroupImage` methods already return Promises when called without callbacks.
- The legacy HTTP helper validates the proxy URL, checks `messengerProxyUsage.isAllowed()`, and configures the request client with the root `https-proxy-agent` plus `messengerProxyUsage.instrumentAgent()`. The request cookie jar remains enabled.
- The MQTT listener validates the proxy URL, checks the same usage meter, and instruments the root `HttpsProxyAgent`; an absent proxy is rejected unless explicit direct mode is active.
- The patch refuses package/version drift and source-seam drift. The post-patch probe parses all package JavaScript and asserts that login, HTTP, MQTT, and both metering guards are present.

The isolated workflow now passes these checks:

- The exact 2.0.1 tarball is patched only under the temporary probe directory; all 79 JavaScript files parse, and login/HTTP/MQTT fail-closed plus metering assertions are true.
- The complete patched package can be required after installing its dependencies in the isolated directory. A package-level login smoke test verifies missing-proxy and unavailable-meter modes reject before login, dashboard `null` direct mode reaches the stubbed HTTP boundary, and `c_user`/`xs` cookies are loaded from the current `{ appState: [...] }` input. The HTTP boundary is replaced with a rejecting stub; no external network or Facebook login occurs.
- The extracted login guard also passes isolated tests for proxy-required mode, dashboard `null` direct mode, environment direct override, and malformed input rejection.
- The generated send/group adapter block executes against stub APIs: Promise send signature and private/group inversion, sequential member add/remove, admin promote/demote mapping, and invalid action rejection all pass. No package login or external network is used in this test.
- An isolated local HTTP CONNECT test uses the package's resolved `request@2.88.2` dependency with the root `https-proxy-agent@5.0.1`. One request reached the local target through exactly one proxy tunnel, and the usage meter accounted for 74 bytes.
- An isolated local secure-WebSocket test uses the package's resolved `websocket-stream@5.5.2` dependency with the same proxy-agent version. One ping/pong exchange traversed exactly one CONNECT tunnel, and the usage meter accounted for 388 bytes.
- Both tests ran against local loopback servers; no Facebook login, Messenger session, or real message delivery was used.

**This remains a compatibility prototype, not production approval.** The tests validate the transport libraries and socket-meter bridge in isolation, while the exact patched package source is only syntax-parsed—not loaded and exercised end to end. Still outstanding are exercising the complete patched package's API setup after a successful authenticated response, verifying every legacy HTTP/upload call site uses the configured request client, testing MQTT reconnect/stop cleanup, executing the send adapter against real package internals with controlled callback/error cases, validating group/command compatibility end to end (including the new group/admin adapters), and running a controlled account delivery/performance comparison. Do not wire this patch into production postinstall or expose a selector until those tests pass.

## Public package-history references

- [npm release comparison: ws3-fca 2.0.1 to 3.0.0](https://my.diffend.io/npm/ws3-fca/2.0.1/3.0.0)
- [npm release comparison: ws3-fca 2.0.1 to 3.1.0](https://my.diffend.io/npm/ws3-fca/2.0.1/3.1.0)

These release comparisons are useful historical context, but the direct 2.0.1 tarball probe found proxy hooks already present in that package. Treat source-level coverage—not release-note wording—as authoritative for the next compatibility decision.


## Expanded package-level transport verification (2026-12-09)

The isolated probe now goes beyond testing the proxy libraries independently:

- The patched, installed 2.0.1 package's own `utils.get`, `utils.post`, `utils.postFormData`, and `utils.cleanGet` helpers were exercised against a local target through the configured CONNECT proxy. All four requests reached the target through four proxy tunnels, and the shared meter accounted for 218 bytes.
- The patched package's actual `src/listenMqtt.js` module was loaded in the isolated runtime. The package's `websocket-stream` transport then completed a local ping/pong over one CONNECT tunnel, with 388 bytes accounted.
- The complete isolated 2.0.1 probe workflow passed on head commit `108b3a6dbee39d48991272823b9efd1f5dfe9028`. Repository compatibility, backend syntax, 3.5.2 migration validation, and Discord runtime checks also passed on that commit.

These checks close the earlier gap where HTTP and WebSocket proxy libraries were tested without the package's own HTTP helper functions. They still do not exercise a real Facebook login, an authenticated Messenger session, the actual `listenMqtt` reconnect/stop lifecycle, recipient-side delivery, or an end-to-end attachment upload through Facebook's API. `postFormData` is tested as the package's multipart transport helper; the full `uploadAttachment` API flow is not yet certified.

## Current enablement decision (2026-12-09)

**Still not production-ready and not selectable.** The production dependency remains `ws3-fca@3.5.2`; no runtime selector, dashboard control, production postinstall patch, merge, or Render deployment has been made. Before 2.0.1 can be offered as an engine, the remaining authenticated-session, listener lifecycle, command/API surface, delivery, and controlled performance tests must pass. A loopback proxy test is not evidence that Facebook accepts the session or that recipients receive messages.
