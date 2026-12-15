export type RuleStep = {
    type: 'waitFor';
    selector: string;
    timeoutMs?: number;
    optional?: boolean;
} | {
    type: 'click';
    selector: string;
    timeoutMs?: number;
    optional?: boolean;
} | {
    type: 'scroll';
    deltaY?: number;
    repeat?: number;
    waitMs?: number;
} | {
    type: 'wait';
    waitMs: number;
};
export interface RulePackConfig {
    matches: string[];
    initScriptPath?: string;
    /** Required when initScriptPath is set. */
    initScriptSha256?: string;
    steps?: RuleStep[];
}
export interface ResolvedRulePack extends RulePackConfig {
    id: string;
    steps: RuleStep[];
}
/** Whether a configured pack covers a host; false for a pack that is not configured. */
export declare function rulePackMatches(packs: Record<string, RulePackConfig>, id: string, hostname: string): boolean;
export declare function resolveRulePack(packs: Record<string, RulePackConfig>, id: string | undefined, targetUrl: string): ResolvedRulePack | undefined;
/** Run a pack's steps while the page is on a host the pack matches: a redirect, or a step that navigates, ends them. */
export declare function applyRuleSteps(page: any, pack: ResolvedRulePack | undefined): Promise<void>;
