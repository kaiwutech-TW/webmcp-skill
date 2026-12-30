/**
 * WebMCP thin wrapper — entry-point detection, name-keyed sync, AbortController registry,
 * contract-fingerprint re-registration, tool-readiness signal, console test bench.
 *
 * Tracks the WebMCP CG draft of 2026-12-29: tools register on `window.toolManager` with
 * `{ name, naturalLanguageProperties, execute, signal }` and enum annotations.
 * Browsers still on the previous shape (`document.modelContext.registerTool(tool, { signal })`
 * with boolean annotations — Chrome's origin trial, ChatGPT desktop as documented 2026-12)
 * are served by the same code: write each tool once in the shape below and the adapter
 * translates it for whichever surface the browser has. Framework-free; MIT.
 */

export interface WebMcpToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Spec ToolAnnotations. Every hint defaults to "unknown", which a cautious agent may treat
 * as the worst case — so declare all that apply, honestly. They are hints, not enforcement.
 */
export interface WebMcpAnnotations {
  /** "none" = only reads · "modifies" = small, easily undone · "consequential" = real-world or irreversible. */
  effectHint?: "unknown" | "none" | "modifies" | "consequential";
  /** "untrusted" = output carries text typed by third parties (see quarantine.ts). */
  outputTrustHint?: "unknown" | "trusted" | "untrusted";
  /** "developer" = debugging/testing tool that end-user agents should skip. */
  audienceHint?: "unknown" | "user" | "developer";
}

/** Spec ToolExecuteCallbackOptions: the browser aborts `signal` when the call is cancelled. */
export interface WebMcpExecuteOptions {
  signal?: AbortSignal;
}

/** How you author a tool. The adapter below turns it into what the browser expects. */
export interface WebMcpTool {
  name: string;
  /** Human-readable label (optional). */
  title?: string;
  /** Written for the model — keep it in English. */
  description: string;
  /** Omitted = a tool that takes no arguments. */
  inputSchema?: Record<string, unknown>;
  /** Omitted = TEXT_RESULT_SCHEMA, the shape textResult() produces. */
  outputSchema?: Record<string, unknown>;
  annotations?: WebMcpAnnotations;
  execute(args: Record<string, unknown>, options?: WebMcpExecuteOptions): Promise<WebMcpToolResult>;
}

type ExecuteCallback = WebMcpTool["execute"];

/** Spec ToolManager (2026-12-29). inputSchema AND outputSchema are required members. */
interface ToolManagerLike {
  registerTool(tool: {
    name: string;
    naturalLanguageProperties: {
      title?: string;
      description: string;
      inputSchema: Record<string, unknown>;
      outputSchema: Record<string, unknown>;
      annotations?: WebMcpAnnotations;
    };
    execute: ExecuteCallback;
    exposedToOrigins?: string[];
    composedUnderAncestorOrigins?: string[];
    signal?: AbortSignal;
  }): Promise<unknown>;
  waitForToolsUntil?(promise: Promise<unknown>): void;
}

/** The previous shape: flat tool dictionary, boolean annotations, options as a 2nd argument. */
interface LegacyModelContextLike {
  registerTool(
    tool: {
      name: string;
      title?: string;
      description: string;
      inputSchema: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
      annotations?: Record<string, boolean>;
      execute: ExecuteCallback;
    },
    options?: { signal?: AbortSignal; exposedTo?: string[] },
  ): Promise<unknown> | unknown;
  waitForToolsUntil?(promise: Promise<unknown>): void;
}

declare global {
  interface Window { toolManager?: ToolManagerLike }
  interface Document { modelContext?: LegacyModelContextLike }
}

export type WebMcpSurface = "toolManager" | "modelContext";
type Entry =
  | { surface: "toolManager"; api: ToolManagerLike }
  | { surface: "modelContext"; api: LegacyModelContextLike };

/**
 * `window.toolManager` first, `document.modelContext` as the fallback — never both: in
 * Chromium the two share one registry, so registering a name on both rejects as a duplicate.
 */
function getEntry(): Entry | undefined {
  if (typeof window !== "undefined" && window.toolManager)
    return { surface: "toolManager", api: window.toolManager };
  if (typeof document !== "undefined" && document.modelContext)
    return { surface: "modelContext", api: document.modelContext };
  return undefined;
}

/** Which registration surface this browser has — handy for the status pill and bug reports. */
export const webMcpSurface = (): WebMcpSurface | undefined => getEntry()?.surface;
export const hasWebMcp = (): boolean => !!getEntry();

/** Chromium rejects an inputSchema whose root is not `"type": "object"`. */
const NO_ARGUMENTS_SCHEMA: Record<string, unknown> = { type: "object", properties: {} };

/** Describes WebMcpToolResult. Agents may reject output that does not match the declared schema. */
export const TEXT_RESULT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    content: {
      type: "array",
      items: {
        type: "object",
        properties: { type: { type: "string", enum: ["text"] }, text: { type: "string" } },
        required: ["type", "text"],
      },
    },
  },
  required: ["content"],
};

/**
 * Enum hints -> the boolean set the previous API took. Chrome 162+ ignores annotations on
 * document.modelContext entirely (the tool then reads as "unknown"); older builds honor these.
 */
function legacyAnnotations(a: WebMcpAnnotations): Record<string, boolean> {
  return {
    readOnlyHint: a.effectHint === "none",
    consequentialHint: a.effectHint === "consequential",
    untrustedContentHint: a.outputTrustHint === "untrusted",
    debugging: a.audienceHint === "developer",
  };
}

function register(entry: Entry, tool: WebMcpTool, signal: AbortSignal): Promise<unknown> {
  const execute: ExecuteCallback = (args, options) => tool.execute(args, options);
  const inputSchema = tool.inputSchema ?? NO_ARGUMENTS_SCHEMA;
  if (entry.surface === "toolManager")
    // Without naturalLanguageProperties the tool registers fine but no agent ever sees it.
    return entry.api.registerTool({
      name: tool.name,
      naturalLanguageProperties: {
        ...(tool.title ? { title: tool.title } : {}),
        description: tool.description,
        inputSchema,
        outputSchema: tool.outputSchema ?? TEXT_RESULT_SCHEMA,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      },
      execute,
      signal,
    });
  return Promise.resolve(entry.api.registerTool({
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: legacyAnnotations(tool.annotations) } : {}),
    execute,
  }, { signal }));
}

/**
 * Tell browser agents the page is still getting its tools ready (session check, route
 * chunk, config fetch...) so their first look at the page waits for `promise` instead of
 * finding nothing. No-op where unsupported; the browser stops waiting on its own
 * (Chrome: 10 s), so a promise that never settles cannot hang agents.
 */
export function holdToolsUntil(promise: Promise<unknown>): void {
  try {
    getEntry()?.api.waitForToolsUntil?.(promise);
  } catch {
    // InvalidStateError: the document is not fully active — nothing to hold.
  }
}

/** Desired toolset (also what the console bench runs, even without WebMCP). */
let registered = new Map<string, WebMcpTool>();
/** One controller per tool the browser holds or is registering. abort == unregister. */
const controllers = new Map<string, AbortController>();
/** Tools whose registerTool() promise actually resolved. */
const live = new Set<string>();
/** Contract fingerprint: if model-facing parts change, re-register. */
const contracts = new Map<string, string>();
const contractOf = (t: WebMcpTool): string =>
  JSON.stringify([t.title ?? null, t.description, t.inputSchema ?? null, t.outputSchema ?? null, t.annotations ?? null]);

export interface SyncReport {
  /** Tools the browser refused (bad or duplicate name, empty description, bad schema, inactive document...). */
  failed: Array<{ name: string; error: unknown }>;
}

function unregister(name: string): void {
  controllers.get(name)?.abort();
  controllers.delete(name);
  contracts.delete(name);
  live.delete(name);
}

/**
 * Sync the full desired toolset. Call whenever role/page/state changes.
 * Diffs by name + contract: abort what disappeared or changed, register what is new.
 * registerTool() is async — a rejection is caught here and the tool is NOT recorded as
 * live. Callers may ignore the returned promise; it never rejects.
 */
export async function syncTools(tools: WebMcpTool[]): Promise<SyncReport> {
  const entry = getEntry();
  const next = new Map(tools.map((t) => [t.name, t]));
  registered = next;
  if (!entry) return { failed: [] };                    // progressive enhancement

  for (const name of [...controllers.keys()]) {
    const incoming = next.get(name);
    if (!incoming || contracts.get(name) !== contractOf(incoming)) unregister(name);
  }

  const pending: Array<Promise<{ name: string; error: unknown } | null>> = [];
  for (const [name, tool] of next) {
    if (controllers.has(name)) continue;
    const ac = new AbortController();
    controllers.set(name, ac);                           // reserve the name synchronously
    contracts.set(name, contractOf(tool));
    let attempt: Promise<unknown>;
    try {
      attempt = register(entry, tool, ac.signal);
    } catch (error) {
      attempt = Promise.reject(error);                   // some builds throw synchronously
    }
    pending.push(attempt.then(
      () => {
        if (controllers.get(name) === ac && !ac.signal.aborted) live.add(name);
        return null;
      },
      (error: unknown) => {
        // Aborting a registration that has not settled rejects it with the abort reason.
        // That is us unregistering, not the browser refusing — don't report it.
        if (ac.signal.aborted) return null;
        // Only roll back if a later sync hasn't already replaced this registration.
        if (controllers.get(name) === ac) { controllers.delete(name); contracts.delete(name); }
        return { name, error };
      },
    ));
  }
  const settled = Promise.all(pending);
  if (pending.length) holdToolsUntil(settled);
  const failed = (await settled).filter((f): f is { name: string; error: unknown } => f !== null);
  return { failed };
}

export const clearTools = (): Promise<SyncReport> => syncTools([]);
/** Tools the browser confirmed — use this for the "WebMCP ready · N tools" pill. */
export const registeredCount = (): number => live.size;

export function textResult(value: unknown): WebMcpToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return { content: [{ type: "text", text }] };
}

/** Console bench — works even without WebMCP support: webmcp.list() / webmcp.execute(...) */
declare global {
  interface Window {
    webmcp?: {
      list(): Array<{ name: string; description: string; effect: string; live: boolean }>;
      execute(name: string, args?: Record<string, unknown>): Promise<string>;
    };
  }
}
if (typeof window !== "undefined") {
  window.webmcp = {
    list: () => [...registered.values()].map((t) => ({
      name: t.name, description: t.description,
      effect: t.annotations?.effectHint ?? "unknown", live: live.has(t.name),
    })),
    execute: async (name, args = {}) => {
      const tool = registered.get(name);
      if (!tool) throw new Error(`No tool "${name}" — registered: ${[...registered.keys()].join(", ")}`);
      const out = await tool.execute(args, { signal: new AbortController().signal });
      return out.content.map((c) => c.text).join("\n");
    },
  };
}
