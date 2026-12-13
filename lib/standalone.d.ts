/**
 * Host-free entry of dsh-browser: the browser service and the two indexed tools (`browser_index`, `browser_call`)
 * without Cordis, the dsh tool registry or the settings card.
 *
 * Embedders (the web-search-pro MCP server) build one {@link StandaloneBrowser}, hand its `service` to whatever
 * consumes the `browser` service, and register `tools` with their own tool host. Each tool is a plain definition:
 * a name, a description, a standard JSON Schema for the input, and a handler that returns the text the model reads.
 *
 * Nothing here imports `@deepseek-ai/cordis` or `@deepseek-ai/dsh-tools`, and the dsh entry (`index.ts`) is
 * unchanged. Every path the plugin would put under `$DSH_HOME` is derived from {@link StandaloneBrowserOptions.dataDir}
 * instead, so a standalone process never reads or writes the dsh home.
 * @module dsh-browser/standalone
 */
import { type Config, type ResolvedConfig } from './config.ts';
import { BrowserService } from './browser-service.ts';
import { AutomationAssetStore } from './automation-assets.ts';
export { BrowserService } from './browser-service.ts';
export { resolveConfig } from './config.ts';
export type { ResolvedConfig } from './config.ts';
/**
 * What to do with a call the dsh approval rules would ask the user about (`kind: 'ask'`). A standalone host has no
 * per-action approval prompt of its own: Claude Code asks once per tool (`browser_call`).
 * - `allow` (default): the host's own permission prompt for `browser_call` is the approval, except for loosening a
 *   browser restriction (approval class `policy`), which is refused unless `policyAsk` is `allow` too.
 * - `deny`: every call the rules would ask about is refused with POLICY_DENIED.
 */
export type AskMode = 'allow' | 'deny';
export interface StandaloneBrowserOptions {
    /** Directory for everything the plugin stores (snapshots, downloads, auth state, policy overlay, automation assets). */
    dataDir: string;
    /** Plain configuration, same keys as the dsh `browser` entry. Path keys given here win over `dataDir`. */
    config?: Partial<Record<keyof Config | string, unknown>>;
    /** See {@link AskMode}. */
    ask?: AskMode;
    /** Loosening a restriction (`policy` approval class) under `ask: allow`. Default `deny`. */
    policyAsk?: AskMode;
}
/** JSON Schema of a tool input (draft 2020-12 subset the MCP spec accepts). */
export interface JsonSchemaObject {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
}
export interface ToolCallExtra {
    signal?: AbortSignal;
}
export interface ToolResult {
    text: string;
    isError: boolean;
    /** The structured value behind the text (an action envelope for `browser_call`). */
    value?: unknown;
}
/** One host-neutral tool definition. */
export interface StandaloneTool {
    name: string;
    description: string;
    inputSchema: JsonSchemaObject;
    /** MCP tool annotations: hints for the client, never a security boundary. */
    annotations: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
        title?: string;
    };
    handler(args: Record<string, unknown>, extra?: ToolCallExtra): Promise<ToolResult>;
}
export interface StandaloneBrowser {
    service: BrowserService;
    assets: AutomationAssetStore;
    config: ResolvedConfig;
    tools: StandaloneTool[];
    close(): Promise<void>;
}
/**
 * The dsh parameter shorthand (`required: true` on a property) as standard JSON Schema: the flag moves to the
 * enclosing object's `required` list, recursively.
 */
export declare function toJsonSchema(shorthand: Record<string, unknown>): JsonSchemaObject;
/** Build the browser service and its two tools. Launches nothing: the browser starts on the first action that needs it. */
export declare function createStandaloneBrowser(options: StandaloneBrowserOptions): StandaloneBrowser;
