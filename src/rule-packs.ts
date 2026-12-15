import crypto from 'node:crypto'
import fs from 'node:fs'

export type RuleStep =
  | { type: 'waitFor'; selector: string; timeoutMs?: number; optional?: boolean }
  | { type: 'click'; selector: string; timeoutMs?: number; optional?: boolean }
  | { type: 'scroll'; deltaY?: number; repeat?: number; waitMs?: number }
  | { type: 'wait'; waitMs: number }

export interface RulePackConfig {
  matches: string[]
  initScriptPath?: string
  /** Required when initScriptPath is set. */
  initScriptSha256?: string
  steps?: RuleStep[]
}

export interface ResolvedRulePack extends RulePackConfig { id: string; steps: RuleStep[] }

function matchHost(hostname: string, values: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return values.some(value => {
    const domain = value.toLowerCase().trim().replace(/^\*\./, '').replace(/\.$/, '')
    return domain.length > 0 && (host === domain || host.endsWith('.' + domain))
  })
}

function validateStep(step: RuleStep): void {
  if ((step.type === 'waitFor' || step.type === 'click') && (!step.selector || step.selector.length > 500)) throw new Error(step.type + ' selector is invalid')
  if ((step.type === 'waitFor' || step.type === 'click') && (step.timeoutMs ?? 15_000) > 30_000) throw new Error(step.type + ' timeoutMs exceeds 30000')
  if (step.type === 'wait' && (step.waitMs < 0 || step.waitMs > 10_000)) throw new Error('waitMs must be between 0 and 10000')
  if (step.type === 'scroll') {
    if ((step.repeat ?? 1) < 1 || (step.repeat ?? 1) > 10) throw new Error('scroll repeat must be between 1 and 10')
    if ((step.waitMs ?? 300) < 0 || (step.waitMs ?? 300) > 5_000) throw new Error('scroll waitMs must be between 0 and 5000')
    if (Math.abs(step.deltaY ?? 2000) > 20_000) throw new Error('scroll deltaY exceeds 20000')
  }
}

/** Whether a configured pack covers a host; false for a pack that is not configured. */
export function rulePackMatches(packs: Record<string, RulePackConfig>, id: string, hostname: string): boolean {
  return matchHost(hostname, packs[id]?.matches ?? [])
}

export function resolveRulePack(packs: Record<string, RulePackConfig>, id: string | undefined, targetUrl: string): ResolvedRulePack | undefined {
  if (!id) return undefined
  const pack = packs[id]
  if (!pack) throw new Error('unknown rule pack: ' + id)
  const url = new URL(targetUrl)
  if (!matchHost(url.hostname, pack.matches ?? [])) throw new Error('rule pack ' + id + ' is not allowed for ' + url.hostname)
  const steps = pack.steps ?? []
  if (steps.length > 25) throw new Error('rule pack has more than 25 steps')
  steps.forEach(validateStep)
  if (pack.initScriptPath) {
    if (!pack.initScriptSha256 || !/^[a-f\d]{64}$/i.test(pack.initScriptSha256)) throw new Error('rule pack init script requires a SHA-256 hash')
    const stat = fs.statSync(pack.initScriptPath)
    if (stat.size > 64 * 1024) throw new Error('rule pack init script exceeds 65536 bytes')
    const actual = crypto.createHash('sha256').update(fs.readFileSync(pack.initScriptPath)).digest('hex')
    if (actual.toLowerCase() !== pack.initScriptSha256.toLowerCase()) throw new Error('rule pack init script hash mismatch')
  }
  return { id, ...pack, steps }
}

/** Run a pack's steps while the page is on a host the pack matches: a redirect, or a step that navigates, ends them. */
export async function applyRuleSteps(page: any, pack: ResolvedRulePack | undefined): Promise<void> {
  if (!pack) return
  const covered = () => { try { return matchHost(new URL(page.url()).hostname, pack.matches ?? []) } catch { return false } }
  for (const step of pack.steps) {
    if (!covered()) return
    try {
      if (step.type === 'waitFor') await page.waitForSelector(step.selector, { timeout: step.timeoutMs ?? 15_000 })
      else if (step.type === 'click') { await page.waitForSelector(step.selector, { timeout: step.timeoutMs ?? 15_000 }); await page.click(step.selector) }
      else if (step.type === 'wait') await page.waitForTimeout(step.waitMs)
      else for (let i = 0; i < (step.repeat ?? 1); i++) { await page.mouse?.wheel(0, step.deltaY ?? 2000); await page.waitForTimeout(step.waitMs ?? 300) }
    } catch (error) {
      if ((step.type === 'waitFor' || step.type === 'click') && step.optional) continue
      throw error
    }
  }
}
