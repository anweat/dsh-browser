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

import fs from 'node:fs'
import path from 'node:path'
import { resolveConfig, type Config, type ResolvedConfig } from './config.ts'
import { BrowserService, sessionKeyFor } from './browser-service.ts'
import { AutomationAssetStore } from './automation-assets.ts'
import { AutomationDevelopmentService } from './automation-development.ts'
import { CALL_TOOL, INDEX_TOOL, findAction } from './actions/registry.ts'
import { renderIndex, type IndexEnvironment } from './actions/index-view.ts'
import { runAction, type RunEnvironment } from './actions/run.ts'
import { policyChangeFor } from './actions/policy.ts'
import { browserCallDecision } from './approval-policy.ts'
import { describeDefaultsLine } from './context-options.ts'
import { CALL_PARAMETERS, INDEX_PARAMETERS, callDescription, indexDescription } from './tool-defs.ts'
import type { ActionContext, ActionEnvelope } from './actions/types.ts'

export { BrowserService } from './browser-service.ts'
export { resolveConfig } from './config.ts'
export type { ResolvedConfig } from './config.ts'

/**
 * What to do with a call the dsh approval rules would ask the user about (`kind: 'ask'`). A standalone host has no
 * per-action approval prompt of its own: Claude Code asks once per tool (`browser_call`).
 * - `allow` (default): the host's own permission prompt for `browser_call` is the approval, except for loosening a
 *   browser restriction (approval class `policy`), which is refused unless `policyAsk` is `allow` too.
 * - `deny`: every call the rules would ask about is refused with POLICY_DENIED.
 */
export type AskMode = 'allow' | 'deny'

export interface StandaloneBrowserOptions {
  /** Directory for everything the plugin stores (snapshots, downloads, auth state, policy overlay, automation assets). */
  dataDir: string
  /** Plain configuration, same keys as the dsh `browser` entry. Path keys given here win over `dataDir`. */
  config?: Partial<Record<keyof Config | string, unknown>>
  /** See {@link AskMode}. */
  ask?: AskMode
  /** Loosening a restriction (`policy` approval class) under `ask: allow`. Default `deny`. */
  policyAsk?: AskMode
}

/** JSON Schema of a tool input (draft 2020-12 subset the MCP spec accepts). */
export interface JsonSchemaObject {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
}

export interface ToolCallExtra {
  signal?: AbortSignal
}

export interface ToolResult {
  text: string
  isError: boolean
  /** The structured value behind the text (an action envelope for `browser_call`). */
  value?: unknown
}

/** One host-neutral tool definition. */
export interface StandaloneTool {
  name: string
  description: string
  inputSchema: JsonSchemaObject
  /** MCP tool annotations: hints for the client, never a security boundary. */
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string }
  handler(args: Record<string, unknown>, extra?: ToolCallExtra): Promise<ToolResult>
}

export interface StandaloneBrowser {
  service: BrowserService
  assets: AutomationAssetStore
  config: ResolvedConfig
  tools: StandaloneTool[]
  close(): Promise<void>
}

/**
 * The dsh parameter shorthand (`required: true` on a property) as standard JSON Schema: the flag moves to the
 * enclosing object's `required` list, recursively.
 */
export function toJsonSchema(shorthand: Record<string, unknown>): JsonSchemaObject {
  return { type: 'object', ...convertProperties(shorthand) }
}

function convertProperties(shorthand: Record<string, unknown>): { properties: Record<string, unknown>; required?: string[] } {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, node] of Object.entries(shorthand)) {
    if (node && typeof node === 'object' && (node as { required?: unknown }).required === true) required.push(name)
    properties[name] = convertNode(node)
  }
  return { properties, ...required.length ? { required } : {} }
}

function convertNode(node: unknown): unknown {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'required' && typeof value === 'boolean') continue
    if (key === 'items') out.items = convertNode(value)
    else if (key === 'properties' && value && typeof value === 'object') {
      const converted = convertProperties(value as Record<string, unknown>)
      out.properties = converted.properties
      if (converted.required) out.required = converted.required
    } else out[key] = value
  }
  return out
}

/** Directory-valued keys and where they go under `dataDir`. */
function pathDefaults(dataDir: string): Record<string, unknown> {
  return {
    snapshotDir: path.join(dataDir, 'snapshots'),
    downloadDir: path.join(dataDir, 'downloads'),
    browserDataDir: dataDir,
  }
}

/** Build the browser service and its two tools. Launches nothing: the browser starts on the first action that needs it. */
export function createStandaloneBrowser(options: StandaloneBrowserOptions): StandaloneBrowser {
  const dataDir = path.resolve(options.dataDir)
  const input: Record<string, unknown> = { ...pathDefaults(dataDir), ...options.config }
  const assetsInput = (input.automationAssets && typeof input.automationAssets === 'object' ? input.automationAssets : {}) as Record<string, unknown>
  input.automationAssets = { ...assetsInput, directory: (assetsInput.directory as string | undefined) ?? path.join(dataDir, 'automations') }
  const config = resolveConfig(input as unknown as Config)
  fs.mkdirSync(config.snapshotDir, { recursive: true })
  const service = new BrowserService(config)
  const assets = new AutomationAssetStore(config.automationAssets)
  const development = new AutomationDevelopmentService(assets, config.automationAssets)
  const runEnv: RunEnvironment = { mode: config.automationMode, options: config.automationAssets, enabled: config.enabled }
  const ask: AskMode = options.ask ?? 'allow'
  const policyAsk: AskMode = options.policyAsk ?? 'deny'
  const promptsNow = () => config.prompts?.current()

  const actionContext = (signal: AbortSignal): ActionContext => ({
    service, config, assets, development,
    // One MCP stdio process serves one client session: every call shares the default browser session.
    session: sessionKeyFor(undefined),
    sessionId: 'mcp',
    agent: undefined,
    signal,
  })

  /** The dsh approval rules, answered without a prompt (see {@link AskMode}). Undefined means run it. */
  const refusal = (action: string, args: Record<string, unknown>): string | undefined => {
    if (!findAction(action)) return undefined
    const callArgs = args as { id?: unknown; action?: unknown }
    const replaysAsset = action === 'automation.run' || (action === 'automation.develop' && callArgs.action === 'test')
    const target = replaysAsset && typeof callArgs.id === 'string' ? assets.get(callArgs.id) : undefined
    const change = policyChangeFor(action, args)
    const preview = change ? service.previewPolicyChange(change) : undefined
    const decision = browserCallDecision(action, args, config.automationMode, target?.kind, action === 'automation.develop' ? target?.recipe : undefined, target ? { id: target.id, name: target.name, revision: target.revision } : undefined, preview)
    if (decision.kind === 'allow') return undefined
    if (decision.kind === 'deny') return decision.reason
    const isPolicy = findAction(action)?.approval === 'policy'
    if (ask === 'allow' && (!isPolicy || policyAsk === 'allow')) return undefined
    return 'needs the user\'s approval, which this host does not ask for per action: ' + decision.reason
  }

  const indexTool: StandaloneTool = {
    name: INDEX_TOOL,
    description: indexDescription(promptsNow()?.tools.browser_index),
    inputSchema: toJsonSchema(INDEX_PARAMETERS as unknown as Record<string, unknown>),
    annotations: { title: 'Browser capability index', readOnlyHint: true, openWorldHint: false },
    async handler(args) {
      const a = args as { group?: string; action?: string; query?: string }
      const prompts = promptsNow()
      const env: IndexEnvironment = { mode: config.automationMode, options: config.automationAssets, enabled: config.enabled, skillAvailable: false, ...prompts ? { prompts } : {} }
      if (a.action === 'target.open' || a.action === 'target.download') {
        env.defaultsLines = {
          'target.open': describeDefaultsLine(config.contextDefaults),
          'target.download': `Defaults in force: downloadDir ${config.downloadDir}, downloadMaxBytes ${config.downloadMaxBytes}. The request is made from this session's context (its login state, proxy and user agent); leave out filename to use the server's name.`,
        }
      }
      if (!a.group && !a.action && !a.query) {
        try {
          const status = await service.status()
          env.runtime = { chromiumInstalled: status.chromiumInstalled, browserReady: status.browser.ready, opencliInstalled: status.opencliInstalled, opencliEnabled: status.opencliEnabled, ...status.opencliUnsupported ? { opencliVersion: status.opencliVersion } : {} }
        } catch { /* runtime facts are best-effort */ }
      }
      const value = renderIndex(a, env)
      return { text: value.text, isError: false, value }
    },
  }

  const callTool: StandaloneTool = {
    name: CALL_TOOL,
    description: callDescription(promptsNow()?.tools.browser_call),
    inputSchema: toJsonSchema(CALL_PARAMETERS as unknown as Record<string, unknown>),
    annotations: { title: 'Run a browser action', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler(args, extra) {
      const action = typeof args.action === 'string' ? args.action : ''
      const callArgs = (args.args && typeof args.args === 'object' ? args.args : {}) as Record<string, unknown>
      const denied = refusal(action, callArgs)
      let envelope: ActionEnvelope
      if (denied) envelope = { ok: false, action, executionStatus: 'failed', error: { code: 'POLICY_DENIED', message: denied, hint: 'Ask the user to change automationMode or the standalone ask settings if this action should run here.' } } as ActionEnvelope
      else envelope = await runAction(action, callArgs, actionContext(extra?.signal ?? new AbortController().signal), runEnv)
      return { text: JSON.stringify(envelope), isError: !envelope.ok, value: envelope }
    },
  }

  return {
    service, assets, config,
    tools: config.enabled ? [indexTool, callTool] : [],
    async close() { await service.close() },
  }
}
