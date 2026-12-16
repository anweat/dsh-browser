/**
 * The browser settings card's form model.
 *
 * Staging, the revision fence, and the snapshot store are owned by the shared
 * `SettingsFormModel` from `@deepseek-ai/dsh-client-ui-primitives` — the same
 * model every official settings page uses — so this module only declares which
 * fields the card edits and how each one converts between stored value and
 * draft text. A save is one `mutate(ops, revision)`; `set`/`unset` per field no
 * longer exist on this Host line.
 * @module dsh-browser/client/form
 */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SettingsFormModel, settingsNumberField, settingsTextField } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsFieldSpec, SettingsFormScope, SettingsFieldState, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'
import { ASSET_POLICY_BOOLEAN_KEYS, ASSET_POLICY_ENUMS, ASSET_POLICY_INTEGER_RANGES, ASSET_POLICY_KEYS, ASSET_POLICY_STRING_KEYS, USAGE_POLICY_BOUNDS, type AssetPolicyKey } from '../policy-keys.ts'
import { crossFieldProblems, fieldProblem } from './field-rules.ts'
import {
  PROPERTY_FIELDS, checkProperties, commentOutProperty, parseProperties, serializeProperties, type LineIssue, type PropertyField,
} from './properties-form.ts'
import { propertyDocs, type DocLang } from './property-docs.ts'
import { POLICY_SPECS, defaultOf, parsePolicyText, valueText, type PolicyFieldName } from './policy-fields.ts'
import { parseProfiles, validAuthProfiles, type AuthProfileEntry } from './auth-profiles-form.ts'
import { parseLoginProfiles, validLoginProfiles, type LoginProfileEntry } from './login-profiles-form.ts'
import { parseMuted, parsePages, validLoginPages, validLoginSuggestions, type PageEntry } from './login-help-form.ts'
import { parseRates, parseScope, parseStrategies, parseWarm, validLoginScope, validLoginStrategies, validSiteRates, validWarmTabs, type RateEntry, type StrategyEntry, type WarmEntry } from './login-routing-form.ts'
import { PROMPT_TEXT_FIELDS, extraEntries, withExtraEntry, canonicalPrompts, pruneDefaultExtras, type PromptDefaults, type PromptExtraEntry, type PromptExtraKind, type PromptExtraValue, extrasText, getAt, setAt, validExtras, validPrompts, withExtras, type PromptTextFieldId } from './prompts-form.ts'

export type SectionField =
  | 'enabled' | 'automationMode' | 'toolSurface' | 'browserRuntime' | 'channel' | 'headless' | 'opencliEnabled'
  | 'autoInstall' | 'storageStatePath' | 'defaultAuthProfile' | 'defaultLoginProfile'
  | 'executablePath' | 'snapshotDir' | 'verbose' | 'cdpPort' | 'maxSessions'
  | 'downloadDir' | 'downloadMaxBytes' | 'allowPrivateHosts'
  | 'viewportMode' | 'viewportWidth' | 'viewportHeight' | 'userAgent' | 'locale' | 'timezoneId' | 'proxyServer' | 'proxyBypass'

/** Retained name for callers that predate the section/JSON split. */
export type SettingField = SectionField

/** One control's state, as the shared form model reports it. */
export type CardFieldState = SettingsFieldState

export interface BrowserCardState extends SettingsFormShell {
  /** Single-input controls. */
  fields: Record<SectionField, CardFieldState>
  /** JSON code-editor controls, kept apart so `fields` stays exhaustively keyed. */
  jsonFields: Record<string, CardFieldState>
  /** The "prompt text" section: views of the one staged `prompts` draft. */
  prompts: PromptsCardState
  /** The "default parameters" editor: one properties text over the plugin-wide default fields. */
  properties: PropertiesCardState
  /** The policy objects as one control per key: the text shown, whether it differs from the default, and why a typed text is refused. */
  policies: Record<PolicyFieldName, Record<string, PolicyKeyState>>
  /** Problems that involve several fields (a custom viewport needs both sizes), by the field that is missing something. They block the save. */
  problems: Record<string, string>
  /** The configuration fields a save would write (staged and different from what is stored), in field order. */
  changes: string[]
}

export interface PolicyKeyState {
  text: string
  overridden: boolean
  problem?: 'invalidNumber' | 'invalidChoice' | 'invalidRange'
}

export interface PropertiesCardState {
  /** What the editor shows: what was typed (kept verbatim while it has problems), else the text printed from the fields. */
  text: string
  /** Line-level problems of the text. Errors block the save. */
  issues: LineIssue[]
  /** The keys that carry an override right now, in display order. */
  overridden: { key: string; value: string }[]
  invalid: boolean
}

export interface PromptsCardState {
  texts: Record<PromptTextFieldId, { text: string; invalid: boolean; /** The stored override is exactly the default text, so it changes nothing. */ sameAsDefault: boolean }>
  skillEnabled: boolean
  /** The JSON box for groups, actions and errorHints. */
  extras: { text: string; invalid: boolean }
  /** The overridden group, action and error-hint entries of the staged draft, for the list. */
  entries: PromptExtraEntry[]
  /** Whether saving would leave a `prompts` entry in the user layer. */
  overridden: boolean
  /** Whether the whole `prompts` draft is one the plugin would refuse to take. */
  invalid: boolean
}

/** A free-text field that clears when emptied, so blanking the control resets it. */
const textField = (field: SectionField): SettingsFieldSpec => settingsTextField(field)

/**
 * A free-text field with a value rule (`field-rules.ts`, the rules the server applies): text the rule refuses is
 * invalid, which blocks the save, instead of being written and dropped at the next start.
 */
const checkedTextField = (field: SectionField): SettingsFieldSpec => {
  const base = settingsTextField(field)
  return { field, format: base.format, parse: text => text.trim() !== '' && fieldProblem(field, text) !== undefined ? undefined : base.parse(text) }
}

/**
 * A boolean field. The card renders a checkbox, so the conversion is explicit
 * rather than relying on the shared model's text round-trip.
 */
const booleanField = (field: SectionField): SettingsFieldSpec => ({
  field,
  format: value => value === true ? 'true' : 'false',
  parse: text => text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined,
})

/**
 * An enumerated field. Accepts only a value on the list, so an unknown string
 * blocks the save instead of writing something the Host would reject.
 */
const enumField = (field: SectionField, values: readonly string[]): SettingsFieldSpec => ({
  field,
  format: value => typeof value === 'string' ? value : values[0] ?? '',
  parse: text => values.includes(text) ? { kind: 'set', value: text } : undefined,
})

/** A whole-number field bounded to a range; an empty draft clears it. */
const rangedNumberField = (field: SectionField, min: number, max: number): SettingsFieldSpec => {
  const base = settingsNumberField(field)
  return {
    field,
    format: base.format,
    parse(text) {
      if (text.trim() === '') return { kind: 'clear' }
      const value = Number(text)
      return Number.isInteger(value) && value >= min && value <= max ? { kind: 'set', value } : undefined
    },
  }
}

/** JSON object field: parses to a record, and an empty draft clears the field. */
const jsonField = (field: string, validate?: (value: Record<string, unknown>) => boolean): SettingsFieldSpec => ({
  field,
  format: value => value && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value, null, 2) : '',
  parse(text) {
    if (text.trim() === '') return { kind: 'clear' }
    try {
      const value = JSON.parse(text) as unknown
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
      const record = value as Record<string, unknown>
      return validate && !validate(record) ? undefined : { kind: 'set', value: record }
    } catch { return undefined }
  },
})

/** A JSON array of strings (Chromium launch arguments): written compactly on one line, an empty draft clears it. */
const stringArrayField = (field: string, validate?: (value: unknown[]) => boolean): SettingsFieldSpec => ({
  field,
  format: value => Array.isArray(value) && value.length ? JSON.stringify(value) : '',
  parse(text) {
    if (text.trim() === '') return { kind: 'clear' }
    try {
      const value = JSON.parse(text) as unknown
      return Array.isArray(value) && value.every(entry => typeof entry === 'string' && entry.length > 0) && (!validate || validate(value)) ? { kind: 'set', value } : undefined
    } catch { return undefined }
  },
})

const ASSET_KEYS: ReadonlySet<string> = new Set(ASSET_POLICY_KEYS)
const NON_NUMERIC_ASSET_KEYS: ReadonlySet<string> = new Set([...ASSET_POLICY_BOOLEAN_KEYS, ...ASSET_POLICY_STRING_KEYS, ...Object.keys(ASSET_POLICY_ENUMS)])

function validAssetPolicy(value: Record<string, unknown>): boolean {
  if (Object.keys(value).some(key => !ASSET_KEYS.has(key))) return false
  return Object.entries(value).every(([key, entry]) => {
    if (ASSET_POLICY_BOOLEAN_KEYS.includes(key as AssetPolicyKey)) return entry === undefined || typeof entry === 'boolean'
    if (ASSET_POLICY_STRING_KEYS.includes(key as AssetPolicyKey)) return entry === undefined || typeof entry === 'string'
    const choices = ASSET_POLICY_ENUMS[key as AssetPolicyKey]
    if (choices) return entry === undefined || choices.includes(String(entry))
    if (NON_NUMERIC_ASSET_KEYS.has(key)) return true
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0) return false
    const range = ASSET_POLICY_INTEGER_RANGES[key as AssetPolicyKey]
    return !range || (Number.isInteger(entry) && entry >= range[0] && entry <= range[1])
  })
}

function validUsagePolicy(value: Record<string, unknown>): boolean {
  if (Object.keys(value).some(key => !(key in USAGE_POLICY_BOUNDS))) return false
  return Object.entries(USAGE_POLICY_BOUNDS).every(([key, [min, max]]) => {
    const entry = value[key]
    return entry === undefined || (typeof entry === 'number' && Number.isInteger(entry) && entry >= min && entry <= max)
  })
}

/**
 * The single-input section fields the card edits, in display order. Every entry
 * must also be `.volatile()` in the Host Config schema: `volatileForm` drops
 * unmarked fields, and the Host would refuse a write to one.
 */
export const FIELD_SPECS: readonly SettingsFieldSpec[] = [
  booleanField('enabled'),
  enumField('automationMode', ['read-only', 'standard', 'autonomous', 'unrestricted']),
  enumField('toolSurface', ['indexed', 'flat']),
  enumField('browserRuntime', ['playwright', 'patchright']),
  textField('channel'),
  rangedNumberField('cdpPort', 1, 65_535),
  rangedNumberField('maxSessions', 1, 64),
  booleanField('headless'),
  booleanField('opencliEnabled'),
  booleanField('autoInstall'),
  textField('storageStatePath'),
  textField('defaultAuthProfile'),
  textField('defaultLoginProfile'),
  textField('executablePath'),
  textField('snapshotDir'),
  checkedTextField('downloadDir'),
  booleanField('allowPrivateHosts'),
  rangedNumberField('downloadMaxBytes', 1, 10 * 1024 * 1024 * 1024),
  enumField('viewportMode', ['window', '720p', '1080p', 'custom']),
  rangedNumberField('viewportWidth', 200, 7680),
  rangedNumberField('viewportHeight', 200, 4320),
  checkedTextField('userAgent'),
  checkedTextField('locale'),
  checkedTextField('timezoneId'),
  checkedTextField('proxyServer'),
  checkedTextField('proxyBypass'),
  booleanField('verbose'),
] as const

/** The JSON-shaped section fields: objects (policies, prompts) and the launch-argument array. */
export const JSON_FIELD_SPECS: readonly SettingsFieldSpec[] = [
  jsonField('usagePolicy', validUsagePolicy),
  jsonField('automationAssets', validAssetPolicy),
  jsonField('prompts', validPrompts),
  jsonField('authProfiles', validAuthProfiles),
  jsonField('loginProfiles', validLoginProfiles),
  jsonField('loginStrategies', validLoginStrategies),
  stringArrayField('loginScope', validLoginScope),
  jsonField('siteRates', validSiteRates),
  jsonField('warmTabs', validWarmTabs),
  jsonField('loginPages', validLoginPages),
  jsonField('loginSuggestions', validLoginSuggestions),
  stringArrayField('args'),
] as const

/**
 * Public config fields the card has no form for, on purpose: nested records (named login states, rule packs with
 * hash-pinned scripts) that are safer to edit in the profile config file. The card names each one and says so, instead
 * of leaving it out without a word. None of them is `.volatile()` in the Host schema, so no form
 * could write them; for `evaluateGrants` and `autoReview` (automatic approval) that is the point.
 */
export const CONFIG_FILE_ONLY_FIELDS = ['rulePacks', 'evaluateGrants', 'autoReview'] as const

/** Section fields rendered as JSON code editors rather than single inputs. */
export const JSON_FIELDS: ReadonlySet<string> = new Set(JSON_FIELD_SPECS.map(spec => spec.field))

/** Every field the card renders, in display order. */
export const ALL_FIELD_SPECS: readonly SettingsFieldSpec[] = [...FIELD_SPECS, ...JSON_FIELD_SPECS]

export class BrowserSettingsController {
  private readonly form: SettingsFormModel<Record<string, unknown>>
  private readonly store: SnapshotStore<BrowserCardState>
  /** What the person typed in the groups/actions/errorHints box, kept verbatim while it is not valid JSON yet. */
  private extrasRaw: string | undefined
  private extrasInvalid = false
  /** The properties text as typed; undefined shows the text printed from the staged fields. */
  private propsRaw: string | undefined
  private propsIssues: LineIssue[] = []
  /** The language of the comments printed in the advanced text; the card sets it from its own language. */
  private docsLang: DocLang = 'en'
  /** What was typed in each prompt control while it differs from what is staged (a text equal to the default stages nothing). */
  private readonly promptRaw: Partial<Record<PromptTextFieldId, string>> = {}
  /** What was typed in a policy key's control while it is not a value the key accepts. */
  private readonly policyRaw: Record<PolicyFieldName, Record<string, string>> = { usagePolicy: {}, automationAssets: {} }

  /** `promptDefaults` reads the plugin's own prompt texts once they are loaded; until then nothing is "equal to default". */
  constructor(
    private readonly scope: SettingsFormScope<Record<string, unknown>>,
    private readonly promptDefaults: () => PromptDefaults | undefined = () => undefined,
  ) {
    this.form = new SettingsFormModel<Record<string, unknown>>(scope, [...ALL_FIELD_SPECS])
    this.store = this.form.bind(() => this.project())
  }

  inject() {
    const actions = this.form.actions()
    return {
      hooks: { browserSettings: this.store },
      ...actions,
      // A control edit replaces whatever was typed in the advanced text: the text is a view of the fields, printed again.
      edit: (field: string, text: string) => { this.dropTypedProperties(); if (field in this.policyRaw) this.policyRaw[field as PolicyFieldName] = {}; actions.edit(field, text) },
      resetField: (field: string) => { this.dropTypedProperties(); actions.resetField(field) },
      // A save is refused while the groups/actions/errorHints box holds something that is not valid.
      save: () => this.save(),
      discard: () => { this.clearPolicyRaw(); this.extrasRaw = undefined; this.extrasInvalid = false; this.propsRaw = undefined; this.propsIssues = []; this.clearPromptRaw(); actions.discard() },
      editProperties: (text: string) => this.editProperties(text),
      setPropertyLanguage: (lang: string) => this.setPropertyLanguage(lang),
      resetProperty: (key: string) => this.resetProperty(key),
      editPromptText: (id: PromptTextFieldId, text: string) => this.editPromptText(id, text),
      setPromptSkillEnabled: (enabled: boolean) => this.setPromptSkillEnabled(enabled),
      editPromptExtras: (text: string) => this.editPromptExtras(text),
      editPolicyKey: (field: PolicyFieldName, key: string, text: string) => this.editPolicyKey(field, key, text),
      saveAuthProfile: (id: string, entry: AuthProfileEntry) => this.saveAuthProfile(id, entry),
      removeAuthProfile: (id: string) => this.removeAuthProfile(id),
      saveLoginProfile: (id: string, entry: LoginProfileEntry) => this.saveLoginProfile(id, entry),
      removeLoginProfile: (id: string) => this.removeLoginProfile(id),
      saveLoginStrategy: (platform: string, entry: StrategyEntry) => this.saveLoginStrategy(platform, entry),
      removeLoginStrategy: (platform: string) => this.removeLoginStrategy(platform),
      setLoginScope: (ids: string[]) => this.setLoginScope(ids),
      saveSiteRate: (platform: string, entry: RateEntry) => this.saveSiteRate(platform, entry),
      removeSiteRate: (platform: string) => this.removeSiteRate(platform),
      setWarmTabs: (entry: WarmEntry) => this.setWarmTabs(entry),
      saveLoginPage: (platform: string, entry: PageEntry) => this.saveLoginPage(platform, entry),
      removeLoginPage: (platform: string) => this.removeLoginPage(platform),
      setLoginMuted: (platforms: string[]) => this.setLoginMuted(platforms),
      resetPromptExtras: () => this.resetPromptExtras(),
      setPromptExtra: (kind: PromptExtraKind, key: string, value: PromptExtraValue | undefined) => this.setPromptExtra(kind, key, value),
    }
  }

  /** Forget the advanced text as typed, so it is printed again from the fields (their edits are already staged). */
  private dropTypedProperties(): void { this.propsRaw = undefined; this.propsIssues = [] }

  /** Rules that span fields, read from the texts the fields hold now (the deployed sizes count when a control does not set them). */
  private crossProblems(): Record<string, string> {
    const text = (key: string) => this.form.field(key).text
    return crossFieldProblems({ viewportMode: text('viewportMode'), viewportWidth: text('viewportWidth'), viewportHeight: text('viewportHeight') })
  }

  /** The fields a save would write: the text differs from the stored one, or a reset leaves the stored override. */
  private changedFields(): string[] {
    const value = this.scope.getSnapshot().value as Record<string, unknown> | undefined
    return ALL_FIELD_SPECS.filter(spec => {
      const state = this.form.field(spec.field)
      return state.text !== spec.format(value?.[spec.field]) || (!state.overridden && this.isStored(spec.field))
    }).map(spec => spec.field)
  }

  private async save(): Promise<void> {
    if (this.extrasInvalid || this.policyHasRaw() || this.propsIssues.some(issue => issue.level === 'error') || Object.keys(this.crossProblems()).length) return
    await this.form.save()
    // What was typed is now the stored value, so the box shows that again. (A failed save keeps the draft and its flag.)
    if (!this.form.shell().failed && (this.extrasRaw !== undefined || this.propsRaw !== undefined || Object.keys(this.promptRaw).length)) {
      this.extrasRaw = undefined
      this.propsRaw = undefined
      this.propsIssues = []
      this.clearPromptRaw()
      this.refresh()
    }
  }

  // --- the default parameters editor: one text over the plugin-wide default fields ------------------------------

  private spec(key: string): SettingsFieldSpec { return ALL_FIELD_SPECS.find(spec => spec.field === key)! }

  /** The text of a field as the plugin has it now (stored, deployed, or default), ignoring anything staged. */
  private storedText(key: string): string { return this.spec(key).format(this.scope.getSnapshot().value?.[key]) }

  private isStored(key: string): boolean {
    const user = this.scope.getSnapshot().user
    return user !== undefined && user !== null && Object.hasOwn(user, key)
  }

  /** Print the text from the fields as they are (staged edits included). */
  private printProperties(): string {
    return serializeProperties(PROPERTY_FIELDS.map(field => {
      const state = this.form.field(field.key)
      return { key: field.key, text: state.text, overridden: state.overridden }
    }), propertyDocs(this.docsLang))
  }

  /**
   * Stage the fields to match a properties text: a key with a value is edited to it, a key without one (commented,
   * deleted, blank) goes back to the default. The staged result is the same per-field `set` / `unset` the one-control
   * form produced, so the saved configuration has the same flat keys and nothing else.
   */
  editProperties(text: string): void {
    this.propsRaw = text
    const parsed = parseProperties(text)
    this.propsIssues = checkProperties(parsed, key => this.form.field(key).text)
    const actions = this.form.actions()
    for (const field of PROPERTY_FIELDS) {
      const entry = parsed.values.get(field.key)
      if (entry) actions.edit(field.key, entry.value)
      else if (this.isStored(field.key)) actions.resetField(field.key)
      else actions.edit(field.key, this.storedText(field.key))
    }
  }

  /** Print the comments of the advanced text in this language (`zh`, anything else is English). Text the person typed is not touched. */
  setPropertyLanguage(lang: string): void {
    const next: DocLang = lang === 'zh' ? 'zh' : 'en'
    if (next === this.docsLang) return
    this.docsLang = next
    this.refresh()
  }

  /** Comment out one key's line: that parameter goes back to the default. */
  resetProperty(key: string): void {
    const current = this.propsRaw ?? this.printProperties()
    const base = this.scope.getSnapshot().base?.[key]
    this.editProperties(commentOutProperty(current, key, this.spec(key).format(base) || (PROPERTY_FIELDS.find(field => field.key === key)?.defaultText ?? '')))
  }

  private projectProperties(): PropertiesCardState {
    const text = this.propsRaw ?? this.printProperties()
    const parsed = parseProperties(text)
    const overridden = PROPERTY_FIELDS.filter(field => parsed.values.has(field.key)).map((field: PropertyField) => ({ key: field.key, value: parsed.values.get(field.key)!.value }))
    return { text, issues: this.propsIssues, overridden, invalid: this.propsIssues.some(issue => issue.level === 'error') }
  }

  // --- the prompt text section: one staged `prompts` draft, several views of it ----------------------------------

  /** The staged `prompts` value as an object (empty when none, or when its text is not JSON). */
  private promptsDraft(): Record<string, unknown> {
    const text = this.form.field('prompts').text
    if (text.trim() === '') return {}
    try {
      const value = JSON.parse(text) as unknown
      return value && typeof value === 'object' && !Array.isArray(value) ? canonicalPrompts(value as Record<string, unknown>) : {}
    } catch { return {} }
  }

  private stagePrompts(value: Record<string, unknown>): void {
    const next = canonicalPrompts(value)
    const stored = this.scope.getSnapshot().value?.prompts
    const same = JSON.stringify(next) === JSON.stringify(stored && typeof stored === 'object' ? canonicalPrompts(stored as Record<string, unknown>) : {})
    // Back at the stored value: stage its own text, so the form no longer counts a change.
    const text = same ? ALL_FIELD_SPECS.find(spec => spec.field === 'prompts')!.format(stored) : Object.keys(next).length ? JSON.stringify(next, null, 2) : ''
    this.form.actions().edit('prompts', text)
  }

  private refresh(): void { this.form.actions().edit('prompts', this.form.field('prompts').text) }

  private clearPromptRaw(): void { for (const key of Object.keys(this.promptRaw)) delete this.promptRaw[key as PromptTextFieldId] }

  /**
   * A prompt text: blank, or exactly the plugin's default text, is NO override. Saving the default as an override
   * would freeze today's wording and hide every later improvement, so the box keeps what was typed (an author may
   * have copied the default to edit it) while nothing is staged for it.
   */
  editPromptText(id: PromptTextFieldId, text: string): void {
    const field = PROMPT_TEXT_FIELDS.find(entry => entry.id === id)!
    const base = this.promptDefaults()?.texts[id]
    const none = text.trim() === '' || (base !== undefined && text === base)
    if (text === '' || !none) delete this.promptRaw[id]; else this.promptRaw[id] = text
    this.stagePrompts(setAt(this.promptsDraft(), field.path, none ? undefined : text))
  }

  setPromptSkillEnabled(enabled: boolean): void {
    this.stagePrompts(setAt(this.promptsDraft(), ['skill', 'enabled'], enabled ? undefined : false))
  }

  editPromptExtras(text: string): void {
    this.extrasRaw = text
    this.extrasInvalid = false
    if (text.trim() === '') { this.stagePrompts(withExtras(this.promptsDraft(), {})); return }
    try {
      const value = JSON.parse(text) as unknown
      if (value && typeof value === 'object' && !Array.isArray(value) && validExtras(value as Record<string, unknown>)) {
        // Entries equal to the plugin's own text are not overrides (see editPromptText).
        const defaults = this.promptDefaults()?.extras
        const effective = defaults ? pruneDefaultExtras(value as Record<string, unknown>, defaults) : value as Record<string, unknown>
        this.stagePrompts(withExtras(this.promptsDraft(), effective))
        return
      }
    } catch { /* reported below */ }
    this.extrasInvalid = true
    this.refresh()
  }

  /**
   * One entry of the groups / actions / errorHints lists, from the entry dialog. An entry equal to the plugin's own
   * text is no override (see editPromptText), so it leaves the list instead of freezing today's wording.
   */
  setPromptExtra(kind: PromptExtraKind, key: string, value: PromptExtraValue | undefined): void {
    this.extrasRaw = undefined
    this.extrasInvalid = false
    const next = withExtraEntry(this.promptsDraft(), kind, key, value)
    const defaults = this.promptDefaults()?.extras
    const extras = Object.fromEntries((['groups', 'actions', 'errorHints'] as const).filter(name => next[name] !== undefined).map(name => [name, next[name]]))
    const effective = defaults ? pruneDefaultExtras(extras, defaults) : extras
    this.stagePrompts(withExtras(next, effective))
  }

  /** Back to the plugin's own text for groups, actions and error hints. */
  resetPromptExtras(): void {
    this.extrasRaw = undefined
    this.extrasInvalid = false
    this.stagePrompts(withExtras(this.promptsDraft(), {}))
  }

  // --- the policy objects, one control per key ---------------------------------------------------------------------

  private clearPolicyRaw(): void { this.policyRaw.usagePolicy = {}; this.policyRaw.automationAssets = {} }
  private policyHasRaw(): boolean { return Object.values(this.policyRaw).some(entries => Object.keys(entries).length > 0) }

  /** The staged policy object (empty when its text is not a JSON object yet). */
  private policyDraft(field: PolicyFieldName): Record<string, unknown> {
    const text = this.form.field(field).text
    if (text.trim() === '') return {}
    try {
      const value = JSON.parse(text) as unknown
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    } catch { return {} }
  }

  /** `value` without the keys that equal their default (and without anything the policy does not know), keys in the card's order. */
  private minimalPolicy(field: PolicyFieldName, value: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const spec of POLICY_SPECS[field]) {
      const entry = value[spec.key]
      if (entry !== undefined && entry !== defaultOf(field, spec.key)) out[spec.key] = entry
    }
    return out
  }

  /**
   * One key of a policy object, from its own control. A text the key does not accept is kept as typed (and blocks the
   * save); an empty text, or the default itself, removes the key so the object holds only what differs.
   */
  editPolicyKey(field: PolicyFieldName, key: string, text: string): void {
    const spec = POLICY_SPECS[field].find(entry => entry.key === key)
    if (!spec) return
    const parsed = parsePolicyText(field, spec, text)
    if (!parsed.ok) { this.policyRaw[field][key] = text; this.form.actions().edit(field, this.form.field(field).text); return }
    delete this.policyRaw[field][key]
    const next = { ...this.policyDraft(field) }
    if (parsed.value === undefined) delete next[key]; else next[key] = parsed.value
    const minimal = this.minimalPolicy(field, next)
    const spec2 = ALL_FIELD_SPECS.find(entry => entry.field === field)!
    const stored = this.scope.getSnapshot().value?.[field]
    const same = JSON.stringify(this.minimalPolicy(field, stored && typeof stored === 'object' ? stored as Record<string, unknown> : {})) === JSON.stringify(minimal)
    this.form.actions().edit(field, same ? spec2.format(stored) : JSON.stringify(minimal, null, 2))
  }

  private projectPolicies(): BrowserCardState['policies'] {
    const out = { usagePolicy: {}, automationAssets: {} } as BrowserCardState['policies']
    for (const field of Object.keys(POLICY_SPECS) as PolicyFieldName[]) {
      const draft = this.policyDraft(field)
      for (const spec of POLICY_SPECS[field]) {
        const raw = this.policyRaw[field][spec.key]
        const value = draft[spec.key] ?? defaultOf(field, spec.key)
        const parsed = raw === undefined ? undefined : parsePolicyText(field, spec, raw)
        out[field][spec.key] = {
          text: raw ?? valueText(value),
          overridden: draft[spec.key] !== undefined && draft[spec.key] !== defaultOf(field, spec.key),
          ...parsed && !parsed.ok ? { problem: parsed.problem } : {},
        }
      }
    }
    return out
  }

  // --- login profiles: the list's dialog stages one edit of the `authProfiles` map ------------------------------

  /** Stage a whole `authProfiles` map; the stored map itself is staged back when they are equal, so the form is clean again. */
  private stageProfiles(next: Record<string, AuthProfileEntry>): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'authProfiles')!
    const stored = this.scope.getSnapshot().value?.authProfiles
    const canonical = (map: Record<string, AuthProfileEntry>) => JSON.stringify(Object.keys(map).sort().map(id => [id, map[id]!.storageStatePath, [...map[id]!.allowedDomains], map[id]!.persistState]))
    const same = canonical(next) === canonical(parseProfiles(spec.format(stored)))
    this.form.actions().edit('authProfiles', same ? spec.format(stored) : JSON.stringify(next, null, 2))
  }

  /** Add or replace one profile. A profile's state-file path is kept as given: the card never rewrites a path it did not create. */
  saveAuthProfile(id: string, entry: AuthProfileEntry): void {
    const current = parseProfiles(this.form.field('authProfiles').text)
    this.stageProfiles({ ...current, [id]: { storageStatePath: entry.storageStatePath, allowedDomains: [...entry.allowedDomains], persistState: entry.persistState } })
  }

  /** Remove one profile from the baseline configuration. */
  removeAuthProfile(id: string): void {
    const current = parseProfiles(this.form.field('authProfiles').text)
    delete current[id]
    this.stageProfiles(current)
  }

  // --- OpenCLI login profiles: the same staging, one `loginProfiles` map -----------------------------------------

  private stageLoginProfiles(next: Record<string, LoginProfileEntry>): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'loginProfiles')!
    const stored = this.scope.getSnapshot().value?.loginProfiles
    const canonical = (map: Record<string, LoginProfileEntry>) => JSON.stringify(Object.keys(map).sort().map(id => [id, map[id]!.label, map[id]!.opencliProfile ?? '', [...map[id]!.platforms]]))
    const same = canonical(next) === canonical(parseLoginProfiles(spec.format(stored)))
    this.form.actions().edit('loginProfiles', same ? spec.format(stored) : JSON.stringify(next, null, 2))
  }

  /** Add or replace one login profile. A blank OpenCLI profile is left out (OpenCLI's own default). */
  saveLoginProfile(id: string, entry: LoginProfileEntry): void {
    const current = parseLoginProfiles(this.form.field('loginProfiles').text)
    const opencliProfile = entry.opencliProfile?.trim()
    this.stageLoginProfiles({ ...current, [id]: { label: entry.label.trim(), ...opencliProfile ? { opencliProfile } : {}, platforms: [...entry.platforms] } })
  }

  /** Remove one login profile; a default that named it is cleared with it, so the save is not left pointing at nothing. */
  removeLoginProfile(id: string): void {
    const current = parseLoginProfiles(this.form.field('loginProfiles').text)
    delete current[id]
    this.stageLoginProfiles(current)
    if (this.form.field('defaultLoginProfile').text === id) this.form.actions().edit('defaultLoginProfile', '')
    // A strategy or scope that names it would point at nothing: take the id out of both (a strategy left with no profile goes too).
    const strategies = parseStrategies(this.form.field('loginStrategies').text)
    if (Object.values(strategies).some(entry => entry.profiles.includes(id))) {
      const kept: Record<string, StrategyEntry> = {}
      for (const [platform, entry] of Object.entries(strategies)) {
        const profiles = entry.profiles.filter(other => other !== id)
        if (profiles.length) kept[platform] = { mode: entry.mode, profiles }
      }
      this.stageStrategies(kept)
    }
    const scope = parseScope(this.form.field('loginScope').text)
    if (scope.includes(id)) this.setLoginScope(scope.filter(other => other !== id))
  }

  // --- OpenCLI login routing: strategies, scope, site rates, warm tabs -------------------------------------------------

  private stageStrategies(next: Record<string, StrategyEntry>): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'loginStrategies')!
    const stored = this.scope.getSnapshot().value?.loginStrategies
    const canonical = (map: Record<string, StrategyEntry>) => JSON.stringify(Object.keys(map).sort().map(platform => [platform, map[platform]!.mode, [...map[platform]!.profiles]]))
    const same = canonical(next) === canonical(parseStrategies(spec.format(stored)))
    this.form.actions().edit('loginStrategies', same ? spec.format(stored) : JSON.stringify(next, null, 2))
  }

  saveLoginStrategy(platform: string, entry: StrategyEntry): void {
    this.stageStrategies({ ...parseStrategies(this.form.field('loginStrategies').text), [platform]: { mode: entry.mode, profiles: [...entry.profiles] } })
  }

  removeLoginStrategy(platform: string): void {
    const current = parseStrategies(this.form.field('loginStrategies').text)
    delete current[platform]
    this.stageStrategies(current)
  }

  /** Stage the user's scope; an empty list clears the setting (not limited). */
  setLoginScope(ids: string[]): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'loginScope')!
    const stored = this.scope.getSnapshot().value?.loginScope
    const same = JSON.stringify(ids) === JSON.stringify(parseScope(spec.format(stored)))
    this.form.actions().edit('loginScope', same ? spec.format(stored) : ids.length ? JSON.stringify(ids) : '')
  }

  private stageRates(next: Record<string, RateEntry>): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'siteRates')!
    const stored = this.scope.getSnapshot().value?.siteRates
    const canonical = (map: Record<string, RateEntry>) => JSON.stringify(Object.keys(map).sort().map(platform => [platform, map[platform]!.minIntervalMs, map[platform]!.maxIntervalMs ?? map[platform]!.minIntervalMs]))
    const same = canonical(next) === canonical(parseRates(spec.format(stored)))
    this.form.actions().edit('siteRates', same ? spec.format(stored) : JSON.stringify(next, null, 2))
  }

  saveSiteRate(platform: string, entry: RateEntry): void {
    this.stageRates({ ...parseRates(this.form.field('siteRates').text), [platform]: { minIntervalMs: entry.minIntervalMs, ...entry.maxIntervalMs === undefined ? {} : { maxIntervalMs: entry.maxIntervalMs } } })
  }

  removeSiteRate(platform: string): void {
    const current = parseRates(this.form.field('siteRates').text)
    delete current[platform]
    this.stageRates(current)
  }

  setWarmTabs(entry: WarmEntry): void {
    const spec = ALL_FIELD_SPECS.find(item => item.field === 'warmTabs')!
    const stored = this.scope.getSnapshot().value?.warmTabs
    const same = JSON.stringify(entry) === JSON.stringify(parseWarm(spec.format(stored)))
    this.form.actions().edit('warmTabs', same ? spec.format(stored) : JSON.stringify({ enabled: entry.enabled, idleSeconds: entry.idleSeconds }, null, 2))
  }

  // --- OpenCLI login help: the addresses and the muted platforms --------------------------------------------------------

  private stagePages(next: Record<string, PageEntry>): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'loginPages')!
    const stored = this.scope.getSnapshot().value?.loginPages
    const canonical = (map: Record<string, PageEntry>) => JSON.stringify(Object.keys(map).sort().map(platform => [platform, map[platform]!.loginUrl ?? '', map[platform]!.registerUrl ?? '']))
    const same = canonical(next) === canonical(parsePages(spec.format(stored)))
    this.form.actions().edit('loginPages', same ? spec.format(stored) : Object.keys(next).length ? JSON.stringify(next, null, 2) : '')
  }

  /** Add or replace one platform's addresses; an empty address falls back to the built-in one, and an entry with neither is removed. */
  saveLoginPage(platform: string, entry: PageEntry): void {
    const clean: PageEntry = { ...entry.loginUrl?.trim() ? { loginUrl: entry.loginUrl.trim() } : {}, ...entry.registerUrl?.trim() ? { registerUrl: entry.registerUrl.trim() } : {} }
    const current = parsePages(this.form.field('loginPages').text)
    if (clean.loginUrl || clean.registerUrl) current[platform] = clean
    else delete current[platform]
    this.stagePages(current)
  }

  removeLoginPage(platform: string): void {
    const current = parsePages(this.form.field('loginPages').text)
    delete current[platform]
    this.stagePages(current)
  }

  /** Stage the platforms muted from login suggestions; an empty list clears the setting. */
  setLoginMuted(platforms: string[]): void {
    const spec = ALL_FIELD_SPECS.find(entry => entry.field === 'loginSuggestions')!
    const stored = this.scope.getSnapshot().value?.loginSuggestions
    const same = JSON.stringify(platforms) === JSON.stringify(parseMuted(spec.format(stored)))
    this.form.actions().edit('loginSuggestions', same ? spec.format(stored) : platforms.length ? JSON.stringify({ muted: platforms }, null, 2) : '')
  }

  snapshot(): BrowserCardState { return this.store.getSnapshot() }

  dispose(): void { this.form.dispose() }

  private project(): BrowserCardState {
    const fields = {} as Record<SectionField, CardFieldState>
    for (const spec of FIELD_SPECS) fields[spec.field as SectionField] = this.form.field(spec.field)
    const jsonFields: Record<string, CardFieldState> = {}
    for (const spec of JSON_FIELD_SPECS) jsonFields[spec.field] = this.form.field(spec.field)
    const shell = this.form.shell()
    const properties = this.projectProperties()
    const problems = this.crossProblems()
    return { ...shell, invalid: shell.invalid || this.extrasInvalid || this.policyHasRaw() || properties.invalid || Object.keys(problems).length > 0, problems, policies: this.projectPolicies(), fields, jsonFields, prompts: this.projectPrompts(jsonFields.prompts!), properties, changes: this.changedFields() }
  }

  private projectPrompts(field: CardFieldState): PromptsCardState {
    const draft = this.promptsDraft()
    const texts = {} as PromptsCardState['texts']
    for (const entry of PROMPT_TEXT_FIELDS) {
      const value = getAt(draft, entry.path)
      const stored = typeof value === 'string' ? value : ''
      const text = this.promptRaw[entry.id] ?? stored
      const base = this.promptDefaults()?.texts[entry.id]
      texts[entry.id] = { text, invalid: text.length > entry.limit, sameAsDefault: stored !== '' && stored === base }
    }
    return {
      texts,
      skillEnabled: getAt(draft, ['skill', 'enabled']) !== false,
      extras: { text: this.extrasRaw ?? extrasText(draft), invalid: this.extrasInvalid },
      entries: extraEntries(draft),
      overridden: field.overridden,
      invalid: field.invalid,
    }
  }
}
