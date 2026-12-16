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
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfig } from "./config.js";
import { BrowserService, sessionKeyFor } from "./browser-service.js";
import { AutomationAssetStore } from "./automation-assets.js";
import { AutomationDevelopmentService } from "./automation-development.js";
import { CALL_TOOL, INDEX_TOOL, findAction } from "./actions/registry.js";
import { renderIndex } from "./actions/index-view.js";
import { runAction } from "./actions/run.js";
import { policyChangeFor } from "./actions/policy.js";
import { browserCallDecision } from "./approval-policy.js";
import { describeDefaultsLine } from "./context-options.js";
import { CALL_PARAMETERS, INDEX_PARAMETERS, callDescription, indexDescription } from "./tool-defs.js";
export { BrowserService } from "./browser-service.js";
export { resolveConfig } from "./config.js";
/**
 * The dsh parameter shorthand (`required: true` on a property) as standard JSON Schema: the flag moves to the
 * enclosing object's `required` list, recursively.
 */
export function toJsonSchema(shorthand) {
    return { type: 'object', ...convertProperties(shorthand) };
}
function convertProperties(shorthand) {
    const properties = {};
    const required = [];
    for (const [name, node] of Object.entries(shorthand)) {
        if (node && typeof node === 'object' && node.required === true)
            required.push(name);
        properties[name] = convertNode(node);
    }
    return { properties, ...required.length ? { required } : {} };
}
function convertNode(node) {
    if (!node || typeof node !== 'object' || Array.isArray(node))
        return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
        if (key === 'required' && typeof value === 'boolean')
            continue;
        if (key === 'items')
            out.items = convertNode(value);
        else if (key === 'properties' && value && typeof value === 'object') {
            const converted = convertProperties(value);
            out.properties = converted.properties;
            if (converted.required)
                out.required = converted.required;
        }
        else
            out[key] = value;
    }
    return out;
}
/** Directory-valued keys and where they go under `dataDir`. */
function pathDefaults(dataDir) {
    return {
        snapshotDir: path.join(dataDir, 'snapshots'),
        downloadDir: path.join(dataDir, 'downloads'),
        browserDataDir: dataDir,
    };
}
/** Build the browser service and its two tools. Launches nothing: the browser starts on the first action that needs it. */
export function createStandaloneBrowser(options) {
    const dataDir = path.resolve(options.dataDir);
    const input = { ...pathDefaults(dataDir), ...options.config };
    const assetsInput = (input.automationAssets && typeof input.automationAssets === 'object' ? input.automationAssets : {});
    input.automationAssets = { ...assetsInput, directory: assetsInput.directory ?? path.join(dataDir, 'automations') };
    const config = resolveConfig(input);
    fs.mkdirSync(config.snapshotDir, { recursive: true });
    const service = new BrowserService(config);
    const assets = new AutomationAssetStore(config.automationAssets);
    const development = new AutomationDevelopmentService(assets, config.automationAssets);
    const runEnv = { mode: config.automationMode, options: config.automationAssets, enabled: config.enabled };
    const ask = options.ask ?? 'allow';
    const policyAsk = options.policyAsk ?? 'deny';
    const promptsNow = () => config.prompts?.current();
    const actionContext = (signal) => ({
        service, config, assets, development,
        // One MCP stdio process serves one client session: every call shares the default browser session.
        session: sessionKeyFor(undefined),
        sessionId: 'mcp',
        agent: undefined,
        signal,
    });
    /** The dsh approval rules, answered without a prompt (see {@link AskMode}). Undefined means run it. */
    const refusal = (action, args) => {
        if (!findAction(action))
            return undefined;
        const callArgs = args;
        const replaysAsset = action === 'automation.run' || (action === 'automation.develop' && callArgs.action === 'test');
        const target = replaysAsset && typeof callArgs.id === 'string' ? assets.get(callArgs.id) : undefined;
        const change = policyChangeFor(action, args);
        const preview = change ? service.previewPolicyChange(change) : undefined;
        const decision = browserCallDecision(action, args, config.automationMode, target?.kind, action === 'automation.develop' ? target?.recipe : undefined, target ? { id: target.id, name: target.name, revision: target.revision } : undefined, preview);
        if (decision.kind === 'allow')
            return undefined;
        if (decision.kind === 'deny')
            return decision.reason;
        const isPolicy = findAction(action)?.approval === 'policy';
        if (ask === 'allow' && (!isPolicy || policyAsk === 'allow'))
            return undefined;
        return 'needs the user\'s approval, which this host does not ask for per action: ' + decision.reason;
    };
    const indexTool = {
        name: INDEX_TOOL,
        description: indexDescription(promptsNow()?.tools.browser_index),
        inputSchema: toJsonSchema(INDEX_PARAMETERS),
        annotations: { title: 'Browser capability index', readOnlyHint: true, openWorldHint: false },
        async handler(args) {
            const a = args;
            const prompts = promptsNow();
            const env = { mode: config.automationMode, options: config.automationAssets, enabled: config.enabled, skillAvailable: false, ...prompts ? { prompts } : {} };
            if (a.action === 'target.open' || a.action === 'target.download') {
                env.defaultsLines = {
                    'target.open': describeDefaultsLine(config.contextDefaults),
                    'target.download': `Defaults in force: downloadDir ${config.downloadDir}, downloadMaxBytes ${config.downloadMaxBytes}. The request is made from this session's context (its login state, proxy and user agent); leave out filename to use the server's name.`,
                };
            }
            if (!a.group && !a.action && !a.query) {
                try {
                    const status = await service.status();
                    env.runtime = { chromiumInstalled: status.chromiumInstalled, browserReady: status.browser.ready, opencliInstalled: status.opencliInstalled, opencliEnabled: status.opencliEnabled, ...status.opencliUnsupported ? { opencliVersion: status.opencliVersion } : {} };
                }
                catch { /* runtime facts are best-effort */ }
            }
            const value = renderIndex(a, env);
            return { text: value.text, isError: false, value };
        },
    };
    const callTool = {
        name: CALL_TOOL,
        description: callDescription(promptsNow()?.tools.browser_call),
        inputSchema: toJsonSchema(CALL_PARAMETERS),
        annotations: { title: 'Run a browser action', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
        async handler(args, extra) {
            const action = typeof args.action === 'string' ? args.action : '';
            const callArgs = (args.args && typeof args.args === 'object' ? args.args : {});
            const denied = refusal(action, callArgs);
            let envelope;
            if (denied)
                envelope = { ok: false, action, executionStatus: 'failed', error: { code: 'POLICY_DENIED', message: denied, hint: 'Ask the user to change automationMode or the standalone ask settings if this action should run here.' } };
            else
                envelope = await runAction(action, callArgs, actionContext(extra?.signal ?? new AbortController().signal), runEnv);
            return { text: JSON.stringify(envelope), isError: !envelope.ok, value: envelope };
        },
    };
    return {
        service, assets, config,
        tools: config.enabled ? [indexTool, callTool] : [],
        async close() { await service.close(); },
    };
}
//# sourceMappingURL=standalone.js.map