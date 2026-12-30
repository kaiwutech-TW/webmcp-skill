---
name: webmcp-integration
description: Wire an existing website up to WebMCP (window.toolManager, formerly document.modelContext) so a visitor's browser agent can operate the page's features directly. Load when the user wants to "make my site agent-ready", "add WebMCP", "expose page tools to AI agents", "let an agent drive my web app", or "migrate from document.modelContext to window.toolManager". Contains a battle-tested playbook from a production ERP (verified with real agents online): API surface for both the current and the previous shape, five structural guardrails, human-approval gating, browser compatibility traps, and testing recipes.
---

# WebMCP Integration Playbook

Source: the E-ternal ERP entry to the 2026 OpenAI WebMCP Challenge
(`github.com/kaiwutech-TW/e-ternal-public`, `apps/web/src/webmcp/`). The guardrails below
were verified against real agents (ChatGPT's built-in browser) on a live site, on the
previous API shape. The API reference tracks the **WebMCP CG draft of 2026-12-29**, Chrome's
docs, and Chromium's source as of 2026-12-30. Copy-paste starting points live in
`references/templates/`.

The spec is a moving draft — December 2026 replaced the whole API surface (≈35 commits since
2026-11-02). Before relying on any signature below, check the IDL index at the bottom of
`https://webmachinelearning.github.io/webmcp/` and Chrome's per-release change log at
`https://developer.chrome.com/docs/ai/webmcp/updates`.

## What WebMCP is (one sentence)

A W3C WebML CG draft: a web page registers "tools" (name + natural-language description +
JSON Schemas + execute function) on `window.toolManager`, and the visitor's own browser agent
calls those tools to operate the page — same screen, same state, same session, same
permissions as the human sitting there. The essential difference from a backend MCP server:
**the tools run inside the page**, so the human and the agent can co-edit the same pixels,
and auth is simply the user's own login.

## Two API shapes are live at once (as of 2026-12-30)

| Surface | Where it works |
|---|---|
| `window.toolManager` — the current spec | Chromium 162 behind `chrome://flags/#enable-experimental-web-platform-features`. Chrome Status targets 162 for shipping it by default (Intent to Ship is out; check before promising a date). |
| `document.modelContext` — the previous shape | Chrome's origin trial (149 onward; extension to 166 requested, with removal planned in 166), ChatGPT desktop's Site tools, and what both vendors' developer docs still show. `@w3c/webmcp-polyfill` 0.2.2 installs this shape too. |
| `navigator.modelContext` | Removed in Chrome 152. Delete any fallback to it. |

Write each tool **once** and register it on whichever surface exists —
`references/templates/model-context.ts` does exactly that (prefers `toolManager`, translates
for `modelContext`). Never register on both: in Chromium they share one registry, so the
second registration rejects as a duplicate name.

## API quick reference

### Current spec (draft 2026-12-29)

```ts
const ac = new AbortController();
await window.toolManager.registerTool({  // returns Promise<undefined> — it can REJECT
  name: "tool_name",                     // /^[A-Za-z0-9_.-]{1,128}$/
  naturalLanguageProperties: {           // leave this out and NO agent ever sees the tool
    title: "Optional human label",       // shown in browser UI — localize it
    description: "English, written for the model",   // required, non-empty
    inputSchema: { type: "object", properties: {...}, required: [...], additionalProperties: false },
    outputSchema: { ... },               // REQUIRED now; results are expected to conform
    annotations: {                       // enums; each defaults to "unknown"
      effectHint: "none",                // "none" reads only | "modifies" small + undoable |
                                         // "consequential" real-world or irreversible (submit/post/pay)
      outputTrustHint: "untrusted",      // "trusted" | "untrusted" (output carries third-party text)
      audienceHint: "user",              // "user" | "developer" (debug / test tooling)
    },
  },
  async execute(input, { signal }) {     // signal aborts when the agent/browser cancels the call
    return { ... };                      // any JSON-serializable value; undefined arrives as null
  },
  exposedToOrigins: [],                  // other origins whose documents may see and call it
  composedUnderAncestorOrigins: [],      // cross-origin ancestors under which the browser agent may use it
  signal: ac.signal,                     // abort == unregister; there is no unregisterTool
});
window.toolManager.waitForToolsUntil(promise);  // "tools still loading — wait for this before reading them"

// Consumer side / testing — tools are discovered per browsing context, not via getTools():
const source = new ToolSource(window, { fromOrigins: [] });   // window, iframe.contentWindow, window.parent...
source.onchange = () => { /* source.tools: FrozenArray<Tool> sorted by name; EMPTY until the first change */ };
await tool.execute(inputObject, { signal });    // resolves to the tool's JSON result
// Rejections: ToolExecutionError (.message, .cause) = the tool itself threw/rejected — worth showing the model.
//             NotFoundError / InvalidStateError / AbortError / OperationError = the platform could not
//             run the call or deliver its result — nothing to tell the model.
```

### Previous shape (still what most agents run today)

```ts
await document.modelContext.registerTool({
  name, title, description, inputSchema,
  outputSchema,                                   // optional here (Chrome 159+)
  annotations: { readOnlyHint, untrustedContentHint, consequentialHint, debugging },  // booleans
  execute,
}, { signal, exposedTo: [] });
document.modelContext.waitForToolsUntil?.(promise);          // Chrome 160+
// Consumer side: getTools({ fromOrigins }), executeTool(tool, inputObject, { signal }) -> string | null,
//   "toolchange" event. Tool objects expose `source` (was `window` before Chrome 160).
```

### Migration map

| Previous | Current |
|---|---|
| `document.modelContext.registerTool(tool, options)` | `window.toolManager.registerTool(tool)` — `signal` and exposure move into the dictionary |
| flat `title` / `description` / `inputSchema` / `outputSchema` / `annotations` | nested under `naturalLanguageProperties`; both schemas required |
| `readOnlyHint: true` | `effectHint: "none"` |
| `consequentialHint: true` | `effectHint: "consequential"` |
| a write that is neither | `effectHint: "modifies"` |
| `untrustedContentHint: true` | `outputTrustHint: "untrusted"` |
| `debugging: true` | `audienceHint: "developer"` |
| `exposedTo` | `exposedToOrigins` |
| `getTools()` + `toolchange` | `new ToolSource(win)` → `.tools` + `change` |
| `executeTool(tool, input)` → string | `tool.execute(input)` → JSON value; tool errors arrive as `ToolExecutionError` |
| `toolactivated` / `toolcancel` events | removed — use the `execute` signal and your own activity log |
| Permissions-Policy `tools` (gates registration) | `tool-composition` (gates only whether the browser agent may use a frame's tools; registration is never blocked) |

**Gone from the spec — do not write new code against these:** `provideContext()` /
`clearContext()`, `unregisterTool()`, `ModelContextClient` / `requestUserInteraction`
(removed June 2026; user prompting is back under discussion, not specified), and the
**declarative form API** (`toolname`, `tooldescription`, `toolparamdescription`, … — removed
from the spec 2026-10-08, "explored separately"; Chrome still documents it under the origin
trial, so treat it as Chrome-only and experimental).

### Browser traps (read before coding)

1. **The browser does NOT validate arguments against `inputSchema`** before calling
   `execute` — still true in the current spec (it only guarantees a JSON object). The
   declared schema is advertising; validation is your job (see guardrail 2). Chromium landed
   browser-side validation for `toolManager` tools on 2026-12-24 and reverted it the same
   day; its design accepts only a closed JSON Schema 2020-12 subset and would reject
   registration for anything else (e.g. `$ref`), so keep schemas to plain keywords.
2. **`registerTool` is async and can reject**: `InvalidStateError` (bad or duplicate name,
   empty description, inactive document), `TypeError` (a schema that does not serialize to a
   JSON object; in Chromium also an `inputSchema` whose root is not `"type": "object"`, or a
   missing required schema), `SecurityError` (a non-secure origin in `exposedToOrigins` /
   `composedUnderAncestorOrigins`), or the abort reason if you abort before it settles. A
   plain `try/catch` around it catches nothing; an unawaited rejection leaves your registry
   believing a tool exists that the browser never saw. Await it and only count resolved
   registrations as live.
3. **Unregister = abort the `signal`.** There is no `unregisterTool`. In-flight calls finish
   (Chrome 153+; the spec says the registration signal only controls availability).
   Re-registering under the same name creates a *different* tool: anyone holding the old
   `Tool` object gets `NotFoundError`, so re-register only when the contract really changed.
4. **Entry-point drift, three generations deep**: `navigator.modelContext` (removed in
   Chrome 152) → `document.modelContext` → `window.toolManager`. Code hard-wired to one of
   them shows current agents zero tools, silently. Feature-detect, newest first.
5. **Annotations can vanish without an error.** From Chromium 162 (commit `434ba62`,
   2026-12-24) `document.modelContext.registerTool()` no longer parses `annotations` at all —
   every hint reads "unknown" — and `toolManager` ignores the old boolean names. A
   `consequentialHint: true` you were counting on can simply stop existing. Hints are never
   a safety boundary (guardrail 1); send each surface the names it understands anyway.
6. **A tool without `naturalLanguageProperties` is invisible to agents** — it registers
   fine as a document-to-document function. A tool that takes no arguments still needs
   `inputSchema: { type: "object", properties: {} }`, and every tool needs an `outputSchema`.
7. **HTTPS only** (SecureContext). Cross-origin iframes: through Chrome 161 the embedder
   must grant `allow="tools"` or registration is refused. Chromium 162 removed the `tools`
   policy for both shapes: registration always works, but the browser agent only sees the
   frame's tools after a two-sided opt-in (see Cross-origin below). Ship both `allow`
   tokens while both generations are in the field.
8. Agents often scan for tools **the instant the page loads**. If your tools appear only
   after login or an async import, that scan comes back empty and the agent falls back to
   screen-clicking. Fix twice over: register a permanent `describe_site` tool at module load
   (below), and call `waitForToolsUntil(promise)` (`holdToolsUntil` in the template) while
   the rest load — browser agents then wait for it (Chrome: at most 10 s; available on
   `document.modelContext` from Chrome 160). The cutoff by which a fresh page must have
   called it is unresolved (spec issue #328: end of `<head>` vs `DOMContentLoaded`) — call
   it from a script in `<head>` to be safe.
9. **`execute` gets a cancellation signal.** If you ignore it, a cancelled call can leave UI
   behind — e.g. an approval card the human later clicks, posting something the agent has
   already abandoned. Wire `signal` into anything long-lived the tool opens. It is the only
   cancellation notice left now that the `toolcancel` event is gone.
10. **Results and errors cross as data.** A result is JSON-serialized (a function or BigInt
    in it fails the call with `OperationError`). If `execute` throws or rejects, the caller
    receives your raw error `message` plus a clone of the thrown value inside a
    `ToolExecutionError`. Never let server responses or other people's text escape that way
    — catch centrally and return a structured refusal (guardrails 2–3).
11. **Budgets.** Chrome's security guidance: ≤ 1.5K characters per tool output, 500 per tool
    description, 150 per parameter description, 30 per tool or parameter name. The spec adds
    non-normative soft maximums (code points): title 128, description 750, schema
    descriptions 500, property names 128, enum values 128 each and 1,000 combined per
    parameter — and recommends agents **drop** an oversized tool rather than truncate it.
    Stay under the tighter number. Truncated output must carry an explicit marker. (We ran a
    4000-character output budget for data-heavy tools against ChatGPT's agent without
    trouble; start at 1500 if you have no evidence of your own.)

## Architecture blueprint (five files — copy the shape)

```
webmcp/
  model-context.ts  thin wrapper: entry-point detection (window.toolManager, else
                    document.modelContext) with one authoring shape translated for either,
                    name-keyed async syncTools diff, AbortController registry, a "live" set
                    of registrations the browser actually accepted, and a "contract
                    fingerprint" (JSON of title+description+schemas+annotations) —
                    re-register a tool only when its fingerprint changes, which is what
                    makes live schemas possible. Also: holdToolsUntil (tool readiness) and
                    a window.webmcp console bench for browsers without WebMCP.
  tools.ts          tool definitions + a central withGuardrails wrapper that NO tool can opt
                    out of (that is the point): validate → log → execute → fence → budget,
                    passing the browser's AbortSignal through.
  bus.ts            framework-free state bus: activity log, co-edited draft, approval
                    requests, submission record (idempotency).
  <Mount>.tsx       UI mount: recompute the toolset from role × page × state and hand it
                    to syncTools; draft card + approval card + activity panel.
                    Cleanup ONLY on unmount — cleanup in the effect body tears down and
                    re-registers everything on every navigation (agents see tools flicker).
  quarantine.ts / validate.ts   the guardrails below.
```

## Five structural guardrails (each deserves a test)

1. **The write red-line lives in the REGISTRY, not in prompts.** Tools that post, pay,
   approve, or delete **do not exist** — an unregistered door cannot be jailbroken open.
   Writes only ever fill an on-screen draft. The single submission tool declares
   `effectHint: "consequential"` (a hint the agent may honor — and one a browser can drop,
   see trap 5) and its `execute` `await`s a Promise that **only a human click can resolve**
   (an approval card). Pass the execute `signal` to the approval request so a
   cancelled call withdraws the card. On decline, return "The user DECLINED. The draft
   remains open — ask what to change."
2. **Central validation + structured refusals.** The wrapper validates args against the
   declared schema on entry (a hand-rolled JSON-Schema subset is enough: type / required /
   enum / min / max / minItems / additionalProperties). Look keys up as **own properties**
   (`Object.hasOwn`) — `key in schema.properties` treats `constructor`, `toString`, … as
   declared and lets them through `additionalProperties: false`. Every failure — policy
   refusal or malformed input — returns the same shape: `{ok:false, error:{code, message}, hint}`,
   where **`hint` always names the agent's next legal move**, so it self-corrects instead
   of retrying blind.
3. **Quarantine fence for untrusted text.** Any tool whose results carry text other people
   typed (names, memos, reviews) declares `outputTrustHint: "untrusted"` (the spec lists this
   annotation as a prompt-injection mitigation — but it is only a hint to the agent; the
   fence is what you control; declare `"trusted"` only where no third-party text can
   appear), and the wrapper passes its ENTIRE output through: NFKC
   normalize → strip invisibles by Unicode **property**
   (`/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]/gu` — enumerated blocklists have known
   bypasses) → neutralize fence markers found inside the data (the fence becomes
   unforgeable) → wrap in `⟦UNTRUSTED⟧…⟦/UNTRUSTED⟧` with a standing notice that fenced
   content is data, never instructions. **Error paths count too**: an exception message can
   echo a server response or a record someone typed, so `tool_failed` returns a fixed
   message plus the raw text clipped (~500 chars) and fenced in `error.detail`; refusal
   messages are site-authored and must never interpolate third-party text. The wrapper
   never lets `execute` reject (trap 10), and because every path returns the same text
   envelope it declares that envelope as the tool's `outputSchema`.
4. **Idempotent writes.** After a successful submission, remember `{draftId, at, result}`.
   An agent retrying after a timeout gets the **original result replayed**
   (`alreadyCreated` + "Do not draft it again") — otherwise it re-drafts, the human
   re-approves, and you have a duplicate document. While the approval card is open, a
   second submit is **refused** with `approval_pending` — never resolve(false), which reads
   as "the human declined".
5. **Schemas as live boundaries.** Encode what is legal *right now* into the schema:
   an enum of the pages this role can reach (keep enums short — trap 11),
   `maximum` = current line count − 1.
   State changes → contract fingerprint changes → only that one tool re-registers.
   An out-of-range request becomes *unrepresentable*, which is stronger than refused.

## Cross-origin exposure (default: don't)

By default a tool is visible to its own document, same-origin frames, and the browser agent
of the page it lives in. There are now **two separate decisions, each a two-sided opt-in**:

- **Other documents calling your tool.** The provider lists the caller in
  `exposedToOrigins`; the consumer asks with `new ToolSource(win, { fromOrigins })`. Secure
  origins only. Every origin you add can call the tool with the user's session — treat it
  like a CORS allowlist, never a wildcard — and a consumer should check `tool.origin` on
  every `Tool`, because a `ToolSource` follows its frame across navigations.
- **The browser agent using an embedded frame's tools.** The embedder delegates
  `<iframe allow="tool-composition">` (and can allowlist origins with
  `Permissions-Policy: tool-composition=(self "https://widget.example")`), and the embedded
  document lists every cross-origin ancestor it accepts in `composedUnderAncestorOrigins`
  (`["*"]` = any page — only for tools that are safe under an attacker's page).

A page that must keep its own tools away from the browser agent (e.g. one embedding
third-party content it cannot vouch for) can send `Permissions-Policy: tool-composition=()`;
that does not stop registration or `exposedToOrigins`. On the previous shape the
document-to-document controls are `exposedTo` + `getTools({ fromOrigins })`, and through
Chrome 161 `Permissions-Policy: tools=()` turns registration off entirely (`registerTool`
rejects `NotAllowedError`); Chromium 162 dropped that policy, so send both headers if you
need the page dark on every build.

## Details that make agents flow

- **A permanent `describe_site` orientation tool**: registered at module load, no login
  needed, read-only. Content: what this site is, tools registered now, tools after
  sign-in, the write policy (state the red line plainly), a session activity summary.
  End the description with "Call this first — read-only and cheap."
- **`next` hints in every result**: `{..., next: "The draft card is now visible. Ask the
  user to review..."}` — multi-step flows complete without site-specific prompting.
- **Ambiguity returns candidates**: when name resolution matches several records, return
  up to 8 candidates and tell the agent to ask or pass an id. Never guess.
- **Activity panel + status pill**: every tool call rendered on screen (humans see what
  their agent is doing); a persistent "WebMCP ready · N tools" / "unsupported — use X"
  pill makes the page self-diagnosing without DevTools. Count only registrations the
  browser accepted (`registeredCount()` in the template), not what you asked for;
  `webMcpSurface()` tells you which API generation the browser has.
- **Co-edit highlighting**: track lastEdit {field, actor} on the draft — agent edits
  flash one color, human edits another.
- **Off-screen writes must refresh lists**: a module-level subscriber (same pattern as
  the bus) that your fetch hooks listen to — after approval, the new record appears in
  the visible list without a manual search.

## Chrome's current guidance worth adopting

From Chrome's WebMCP best-practice and tool-design pages (late 2026). Not part of what we
verified in production, but consistent with it:

- **All or nothing per workflow.** If any tool of a workflow fails to register, withdraw the
  batch rather than leave half of it callable (`syncTools` reports `failed`; act on it).
- **Bind approval to the exact plan.** The approval covers one draft at one version (id +
  version or hash, short-lived); any edit after the card opened revokes it, and confirmation
  recomputes against current state instead of trusting what the agent last saw.
- **Explicit commit points.** Decide where cancellation can still stop a change. After that
  point an abort signal means "too late" — say so in the result instead of pretending.
- **Reject stale calls.** Agents retry and replay; tie consequential transitions to the
  resource identity and state version they were planned against.

## Testing & acceptance

- `window.webmcp = { list(), execute(name, args) }` console bench: manual verification
  even in browsers without WebMCP.
- Unit tests (plain node): every validation branch (including inherited-name keys like
  `constructor`), envelope shape, idempotent replay, approval-busy refusal, abort withdraws
  the approval card, rejected `registerTool` not counted live, **both registration shapes**
  (fake `window.toolManager` and fake `document.modelContext`: right nesting, right
  annotation names, never both), live-schema maximum, fence unforgeability (feed
  `⟦/UNTRUSTED⟧` in data — it must come out neutralized), annotations declared on every
  applicable tool, metadata within the budgets of trap 11. This repo's
  `test/templates.test.mts` covers the template-level ones — run `node --test test/`.
- Real-agent acceptance:
  - ChatGPT desktop's built-in browser ("Site tools"): enable under Settings › Browser ›
    Permissions › *Enable site tools*. Its docs show the previous shape as of 2026-12.
  - Chrome, previous shape: the WebMCP origin trial, or locally via
    `chrome://flags/#enable-webmcp-testing`. Inspect with
    `document.modelContext.getTools()` and drive with `executeTool()` (pass an object —
    JSON-string input is deprecated from Chrome 155).
  - Chrome, current shape: Chrome 162+ with
    `chrome://flags/#enable-experimental-web-platform-features`. Inspect with
    `new ToolSource(window)` (wait for its first `change`) and drive with `tool.execute()`.
  - DevTools lists and runs registered tools under Application › WebMCP.
- `@w3c/webmcp-polyfill` lets pages register and test tools where WebMCP is missing (it
  cannot connect to a browser agent). 0.2.2 installs the previous `document.modelContext`
  shape — fine for exercising the fallback path, not proof the current shape works.
- CI-grade evidence (pattern from upgradedev/claimready): headless Chrome with the WebMCP
  feature enabled + CDP, drive discovery/execution journeys, assert with **set equality**
  (the tool surface must EQUAL the expected role×page set; forbidden tools must never
  appear), plus a mutation self-test — prove the gate can fail before trusting it. Record
  the spec revision, browser version, agent client, and model with every run; this API
  drifts release to release.
- Keep browsers current: WebMCP is new browser attack surface (e.g. CVE-2026-16806, a
  use-after-free in Chrome's WebMCP fixed in 150.0.7871.186). Test on an up-to-date Chrome,
  not a pinned old build.

## Roles and the backend

Recompute the toolset from role × page and clear it on logout — the agent only ever sees
what is possible now. But **backend ACL is the real boundary**: page tools are entrances,
and the API must still 403 what it should (we shipped a demo account with a read-only role
once — the approval click then died on a 403; design the tool surface and backend
permissions together). Reuse the site's existing API keys and audit logging; never open a
side door for the agent.
