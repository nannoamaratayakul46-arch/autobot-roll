# ws3-fca 2.0.1 legacy-engine readiness

Status: **blocked from runtime selection**. The production dependency remains pinned to `ws3-fca@3.5.2`.

This document is the acceptance gate for evaluating the historical 2.0.1 engine. It is deliberately not a runtime selector: adding a selector before these checks pass could start a Messenger session that cannot use the current network safeguards or bot feature adapters.

## Verified version differences

| Surface | Historical 2.0.1 behavior | Current 3.5.2 integration | Required work |
|---|---|---|---|
| Login credentials | The historical bot passed the app-state array directly to `login(input, options, callback)`. | Current code passes `{ appState: loginInput }` and observes both callback and Promise failure. | Implement and test a version-specific login adapter; test malformed and expired sessions. |
| Proxy | Proxy support was added in the 3.0.0 release line; 2.0.1 predates that feature. | Current login requires a verified proxy and the MQTT transport is patched to use the root pinned proxy agent. | **Hard blocker:** prove every HTTP and MQTT connection can be routed through the configured proxy without bypass. If this cannot be done safely, 2.0.1 cannot be offered on this Render service. |
| Message send | The 2.0.1 API used callback-style `sendMessage(message, threadID[, callback][, messageID])`. | Current adapter calls the 3.5.2 Promise signature and preserves the Traffic Governor callback bridge. | Build a dedicated legacy send adapter and verify text, reply, attachment, private and group delivery semantics. |
| Group operations | Historical method names/signatures differ from the current adapter surface. | Current code uses 3.5.2-specific `gcname`, `nickname`, `gcmember`, and `gcrule` paths with verification. | Verify every operation independently; unsupported operations must fail closed and be hidden/disabled in the UI. |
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
- npm package release comparison: the 2.0.1 to 3.0.0 change adds the documented proxy-support feature and changes the messaging API surface.
- Current repository compatibility audit: `docs/ws3-fca-3.5.2-compatibility.md` and `scripts/audit-ws3-fca-compat.js`.

This document records a test plan and known blockers; it does not claim the 2.0.1 package has passed any live authentication, proxy, delivery, command, or performance test.
