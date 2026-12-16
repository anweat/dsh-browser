/**
 * "OpenCLI login profiles": which Chrome profile (as OpenCLI knows it) each platform search runs in, which one is the
 * default, and what the plugin has seen of each profile's logins. Not the storageState profiles of the access group.
 *
 * The profile list is a list with a dialog, staged like every other control; the status list below it reads the
 * plugin's answer (`loginProfiles`) and offers a per-platform "Check" that runs only when pressed.
 * @module dsh-browser/client/group-login
 */

import { useState } from 'react'
import { helpPlatformProblem, pageUrlProblem, parseMuted, parsePages, LOGIN_URL_MAX, type PageEntry } from './login-help-form.ts'
import { loginIdProblem, loginLabelProblem, loginOpencliProblem, loginPlatformProblem, parseLoginProfiles, relativeAge, type LoginProfileEntry } from './login-profiles-form.ts'
import { LOGIN_STRATEGY_MAX_PROFILES, SITE_RATE_DEFAULT, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS, parseRates, parseScope, parseStrategies, parseWarm, rateFromText, rateProblem, routingPlatformProblem, routingProfileProblem, type RateEntry, type StrategyEntry } from './login-routing-form.ts'
import { LOGIN_MAX_PROFILES } from './login-profiles-form.ts'
import { checkKey, type AuthLoginViewRow, type LoginProfileViewRow, type LoginStatusRowView } from './login-status-client.ts'
import { controlId, fill, rowLabels, useField, useOverriddenCount, type Card } from './field-rows.tsx'
import { styles as css } from './styles.ts'
import { Badge, Btn, Chips, Dialog, Group, Item, Row, Select, SubHead, TextInput, Toggle, UnitInput, type Tone } from './ui-kit.tsx'

export const LOGIN_FIELDS = ['defaultLoginProfile', 'loginStrategies', 'loginScope', 'siteRates', 'warmTabs', 'loginPages', 'loginSuggestions'] as const

function useStaged(card: Card) {
  const text = card.useBrowserSettings(snapshot => snapshot.jsonFields.loginProfiles?.text ?? '')
  const disabled = card.useBrowserSettings(snapshot => !snapshot.writable)
  const profiles = parseLoginProfiles(text)
  return { profiles, ids: Object.keys(profiles).sort(), disabled }
}

function LoginDialog(props: { card: Card; id?: string; entry?: LoginProfileEntry; existing: readonly string[]; disabled: boolean; onClose: () => void }) {
  const { card, entry } = props
  const { t } = card
  const editing = props.id !== undefined
  const [id, setId] = useState(props.id ?? '')
  const [label, setLabel] = useState(entry?.label ?? '')
  const [opencli, setOpencli] = useState(entry?.opencliProfile ?? '')
  const [platforms, setPlatforms] = useState<string[]>(entry?.platforms ?? [])
  const [confirmRemove, setConfirmRemove] = useState(false)
  const idRefused = editing || id === '' ? undefined : loginIdProblem(id, props.existing)
  const labelBad = label !== '' && loginLabelProblem(label)
  const opencliBad = loginOpencliProblem(opencli)
  const complete = (editing || (id !== '' && !idRefused)) && label.trim() !== '' && !labelBad && !opencliBad
  const save = () => {
    if (!complete) return
    card.saveLoginProfile(editing ? props.id! : id, { label, ...opencli.trim() ? { opencliProfile: opencli } : {}, platforms })
    props.onClose()
  }
  return <Dialog open title={editing ? t('loginEdit') : t('loginNew')} closeLabel={t('close')} onClose={props.onClose}
    footer={<>
      {editing ? (confirmRemove
        ? <Btn danger disabled={props.disabled} onClick={() => { card.removeLoginProfile(props.id!); props.onClose() }} data="login-remove-confirm">{t('loginRemoveConfirm')}</Btn>
        : <Btn danger disabled={props.disabled} onClick={() => setConfirmRemove(true)} data="login-remove">{t('loginRemove')}</Btn>) : null}
      <Btn onClick={props.onClose} data="login-cancel">{t('cancel')}</Btn>
      <Btn primary disabled={!complete || props.disabled} onClick={save} data="login-save">{t('done')}</Btn>
    </>}>
    {confirmRemove ? <p className={css.rowHint} role="note">{t('loginRemoveNote')}</p> : null}
    <Row id="dsb-login-id" label={t('loginId')} hint={t('loginIdHint')} invalid={!!idRefused} problem={idRefused ? t(idRefused) : undefined} labels={rowLabels(t)} wide>
      {editing ? <code>{props.id}</code> : <TextInput id="dsb-login-id" value={id} invalid={!!idRefused} disabled={props.disabled} placeholder="work" code onChange={setId} />}
    </Row>
    <Row id="dsb-login-label" label={t('loginLabel')} hint={t('loginLabelHint')} invalid={labelBad} problem={t('loginLabelInvalid')} labels={rowLabels(t)} wide>
      <TextInput id="dsb-login-label" value={label} invalid={labelBad} disabled={props.disabled} placeholder="Work Chrome" onChange={setLabel} />
    </Row>
    <Row id="dsb-login-opencli" label={t('loginOpencli')} hint={t('loginOpencliHint')} invalid={opencliBad} problem={t('loginOpencliInvalid')} labels={rowLabels(t)} wide>
      <TextInput id="dsb-login-opencli" value={opencli} invalid={opencliBad} disabled={props.disabled} placeholder={t('loginOpencliDefault')} code onChange={setOpencli} />
    </Row>
    <Row id="dsb-login-platforms" label={t('loginPlatforms')} hint={t('loginPlatformsHint')} labels={rowLabels(t)} wide>
      <Chips id="dsb-login-platforms" values={platforms} disabled={props.disabled} placeholder="zhihu" addLabel={t('loginPlatforms')} removeLabel={t('remove')} onChange={setPlatforms}
        check={(value, existing) => { const refused = loginPlatformProblem(value, existing); return refused ? t(refused) : undefined }} />
    </Row>
  </Dialog>
}

function ProfileList({ card }: { card: Card }) {
  const { t } = card
  const { profiles, ids, disabled } = useStaged(card)
  const [dialog, setDialog] = useState<{ id?: string } | undefined>()
  return <Row field="loginProfiles" label={t('loginProfiles')} hint={t('loginProfilesHint')} help={t('loginProfilesHelp')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-login-profiles>
      {ids.length === 0 ? <p className={css.empty}>{t('loginProfilesEmpty')}</p> : null}
      {ids.map(id => {
        const entry = profiles[id]!
        return <Item key={id} data={id} title={<><strong>{entry.label || id}</strong> <code>{id}</code></>}
          badges={<Badge tone="neutral">{fill(t('loginPlatformsCount'), { n: entry.platforms.length })}</Badge>}
          meta={<>OpenCLI: <code>{entry.opencliProfile ?? t('loginOpencliDefault')}</code>{entry.platforms.length ? ` · ${entry.platforms.join(', ')}` : ` · ${t('loginNoPlatforms')}`}</>}
          actions={<Btn disabled={disabled} onClick={() => setDialog({ id })} data="login-edit">{t('edit')}</Btn>} />
      })}
    </div>
    <div><Btn disabled={disabled} onClick={() => setDialog({})} data="login-add">{t('loginAdd')}</Btn></div>
    {dialog ? <LoginDialog key={dialog.id ?? '\u0000new'} card={card} id={dialog.id} entry={dialog.id ? profiles[dialog.id] : undefined} existing={ids} disabled={disabled} onClose={() => setDialog(undefined)} /> : null}
  </Row>
}

function DefaultRow({ card }: { card: Card }) {
  const { t } = card
  const { ids } = useStaged(card)
  const field = useField(card, 'defaultLoginProfile')
  const id = controlId('defaultLoginProfile')
  const current = field.state.text
  const missing = current !== '' && !ids.includes(current)
  return <Row field="defaultLoginProfile" id={id} label={t('defaultLoginProfile')} hint={t('defaultLoginProfileHint')} overridden={field.state.overridden} invalid={field.state.invalid || missing}
    problem={missing ? `${current} ${t('defaultLoginProfileMissing')}` : t('invalid')} disabled={field.disabled} labels={rowLabels(t)} onReset={field.reset}>
    <Select id={id} value={current === '' ? '__none__' : current} muted={!field.state.overridden} invalid={missing} disabled={field.disabled}
      options={[{ value: '__none__', label: t('defaultLoginProfileNone') }, ...ids.map(entry => ({ value: entry, label: entry }))]}
      onChange={value => field.edit(value === '__none__' ? '' : value)} />
  </Row>
}


// -- routing: strategies, scope, site rates, warm tabs -------------------------------------------------------------

function useRouting(card: Card) {
  const read = (name: string) => card.useBrowserSettings(snapshot => snapshot.jsonFields[name]?.text ?? '')
  const disabled = card.useBrowserSettings(snapshot => !snapshot.writable)
  return { strategies: parseStrategies(read('loginStrategies')), scope: parseScope(read('loginScope')), rates: parseRates(read('siteRates')), warm: parseWarm(read('warmTabs')), disabled }
}

function StrategyDialog(props: { card: Card; platform?: string; entry?: StrategyEntry; existing: readonly string[]; known: readonly string[]; disabled: boolean; onClose: () => void }) {
  const { card, entry } = props
  const { t } = card
  const editing = props.platform !== undefined
  const [platform, setPlatform] = useState(props.platform ?? '')
  const [mode, setMode] = useState<'fixed' | 'failover'>(entry?.mode ?? 'failover')
  const [profiles, setProfiles] = useState<string[]>(entry?.profiles ?? [])
  const [confirmRemove, setConfirmRemove] = useState(false)
  const refused = editing || platform === '' ? undefined : routingPlatformProblem(platform, props.existing)
  const complete = (editing || (platform !== '' && !refused)) && profiles.length >= 1
  const save = () => {
    if (!complete) return
    card.saveLoginStrategy(editing ? props.platform! : platform, { mode, profiles })
    props.onClose()
  }
  return <Dialog open title={editing ? t('strategyEdit') : t('strategyNew')} closeLabel={t('close')} onClose={props.onClose}
    footer={<>
      {editing ? (confirmRemove
        ? <Btn danger disabled={props.disabled} onClick={() => { card.removeLoginStrategy(props.platform!); props.onClose() }} data="strategy-remove-confirm">{t('loginRemoveConfirm')}</Btn>
        : <Btn danger disabled={props.disabled} onClick={() => setConfirmRemove(true)} data="strategy-remove">{t('strategyRemove')}</Btn>) : null}
      <Btn onClick={props.onClose} data="strategy-cancel">{t('cancel')}</Btn>
      <Btn primary disabled={!complete || props.disabled} onClick={save} data="strategy-save">{t('done')}</Btn>
    </>}>
    <Row id="dsb-strategy-platform" label={t('strategyPlatform')} hint={t('strategyPlatformHint')} invalid={!!refused} problem={refused ? t(refused) : undefined} labels={rowLabels(t)} wide>
      {editing ? <code>{props.platform}</code> : <TextInput id="dsb-strategy-platform" value={platform} invalid={!!refused} disabled={props.disabled} placeholder="zhihu" code onChange={setPlatform} />}
    </Row>
    <Row id="dsb-strategy-mode" label={t('strategyMode')} hint={t(mode === 'fixed' ? 'strategyModeFixedHint' : 'strategyModeFailoverHint')} labels={rowLabels(t)} wide>
      <Select id="dsb-strategy-mode" value={mode} disabled={props.disabled} options={[{ value: 'fixed', label: t('strategyModeFixed') }, { value: 'failover', label: t('strategyModeFailover') }]} onChange={value => setMode(value === 'fixed' ? 'fixed' : 'failover')} />
    </Row>
    <Row id="dsb-strategy-profiles" label={t('strategyProfiles')} hint={t('strategyProfilesHint')} labels={rowLabels(t)} wide>
      <Chips id="dsb-strategy-profiles" values={profiles} disabled={props.disabled} placeholder={props.known[0] ?? 'work'} addLabel={t('strategyProfiles')} removeLabel={t('remove')} onChange={setProfiles}
        check={(value, existing) => { const problem = routingProfileProblem(value, props.known, existing, LOGIN_STRATEGY_MAX_PROFILES); return problem ? t(problem) : undefined }} />
    </Row>
    <p className={css.rowHint} role="note">{t('strategyNoRisk')}</p>
  </Dialog>
}

function StrategyList({ card }: { card: Card }) {
  const { t } = card
  const { strategies, disabled } = useRouting(card)
  const { ids: known } = useStaged(card)
  const [dialog, setDialog] = useState<{ platform?: string } | undefined>()
  const platforms = Object.keys(strategies).sort()
  return <Row field="loginStrategies" label={t('loginStrategies')} hint={t('loginStrategiesHint')} help={t('loginStrategiesHelp')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-login-strategies>
      {platforms.length === 0 ? <p className={css.empty}>{t('loginStrategiesEmpty')}</p> : null}
      {platforms.map(platform => {
        const entry = strategies[platform]!
        return <Item key={platform} data={platform} title={<code>{platform}</code>}
          badges={<Badge tone="info">{t(entry.mode === 'fixed' ? 'strategyModeFixed' : 'strategyModeFailover')}</Badge>}
          meta={entry.profiles.map((id, index) => `${index + 1}. ${id}`).join('  ')}
          actions={<Btn disabled={disabled} onClick={() => setDialog({ platform })} data="strategy-edit">{t('edit')}</Btn>} />
      })}
    </div>
    <div><Btn disabled={disabled || known.length === 0} onClick={() => setDialog({})} data="strategy-add">{t('strategyAdd')}</Btn></div>
    {dialog ? <StrategyDialog key={dialog.platform ?? '\u0000new'} card={card} platform={dialog.platform} entry={dialog.platform ? strategies[dialog.platform] : undefined} existing={platforms} known={known} disabled={disabled} onClose={() => setDialog(undefined)} /> : null}
  </Row>
}

function ScopeRow({ card }: { card: Card }) {
  const { t } = card
  const { scope, disabled } = useRouting(card)
  const { ids: known } = useStaged(card)
  return <Row field="loginScope" label={t('loginScope')} hint={t('loginScopeHint')} help={t('loginScopeHelp')} labels={rowLabels(t)} wide>
    <Chips values={scope} disabled={disabled} placeholder={known[0] ?? 'work'} addLabel={t('loginScope')} removeLabel={t('remove')} onChange={card.setLoginScope}
      check={(value, existing) => { const problem = routingProfileProblem(value, known, existing, LOGIN_MAX_PROFILES); return problem ? t(problem) : undefined }} />
    <p className={css.rowHint} role="note" data-dsb-scope-line>{scope.length ? `${t('loginScopeLine')}${scope.join('、')}` : t('loginScopeNone')}</p>
  </Row>
}

function RateDialog(props: { card: Card; platform?: string; entry?: RateEntry; existing: readonly string[]; disabled: boolean; onClose: () => void }) {
  const { card, entry } = props
  const { t } = card
  const editing = props.platform !== undefined
  const [platform, setPlatform] = useState(props.platform ?? '')
  const [min, setMin] = useState(entry ? String(entry.minIntervalMs) : String(SITE_RATE_DEFAULT.minIntervalMs))
  const [max, setMax] = useState(entry?.maxIntervalMs !== undefined ? String(entry.maxIntervalMs) : entry ? '' : String(SITE_RATE_DEFAULT.maxIntervalMs))
  const [confirmRemove, setConfirmRemove] = useState(false)
  const refused = editing || platform === '' ? undefined : routingPlatformProblem(platform, props.existing)
  const problem = rateProblem(min, max)
  const complete = (editing || (platform !== '' && !refused)) && !problem
  const save = () => {
    const rate = rateFromText(min, max)
    if (!complete || !rate) return
    card.saveSiteRate(editing ? props.platform! : platform, rate)
    props.onClose()
  }
  const unit = t('rateUnit')
  return <Dialog open title={editing ? t('rateEdit') : t('rateNew')} closeLabel={t('close')} onClose={props.onClose}
    footer={<>
      {editing ? (confirmRemove
        ? <Btn danger disabled={props.disabled} onClick={() => { card.removeSiteRate(props.platform!); props.onClose() }} data="rate-remove-confirm">{t('loginRemoveConfirm')}</Btn>
        : <Btn danger disabled={props.disabled} onClick={() => setConfirmRemove(true)} data="rate-remove">{t('rateRemove')}</Btn>) : null}
      <Btn onClick={props.onClose} data="rate-cancel">{t('cancel')}</Btn>
      <Btn primary disabled={!complete || props.disabled} onClick={save} data="rate-save">{t('done')}</Btn>
    </>}>
    <Row id="dsb-rate-platform" label={t('strategyPlatform')} hint={t('strategyPlatformHint')} invalid={!!refused} problem={refused ? t(refused) : undefined} labels={rowLabels(t)} wide>
      {editing ? <code>{props.platform}</code> : <TextInput id="dsb-rate-platform" value={platform} invalid={!!refused} disabled={props.disabled} placeholder="zhihu" code onChange={setPlatform} />}
    </Row>
    <Row id="dsb-rate-min" label={t('rateMin')} hint={t('rateMinHint')} invalid={problem === 'rateMinInvalid'} problem={problem === 'rateMinInvalid' ? t('rateMinInvalid') : undefined} labels={rowLabels(t)} wide>
      <UnitInput id="dsb-rate-min" value={min} unit={unit} invalid={problem === 'rateMinInvalid'} disabled={props.disabled} onChange={setMin} />
    </Row>
    <Row id="dsb-rate-max" label={t('rateMax')} hint={t('rateMaxHint')} invalid={problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin'} problem={problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin' ? t(problem) : undefined} labels={rowLabels(t)} wide>
      <UnitInput id="dsb-rate-max" value={max} unit={unit} invalid={problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin'} disabled={props.disabled} onChange={setMax} />
    </Row>
  </Dialog>
}

function RateList({ card }: { card: Card }) {
  const { t } = card
  const { rates, disabled } = useRouting(card)
  const [dialog, setDialog] = useState<{ platform?: string } | undefined>()
  const platforms = Object.keys(rates).sort()
  return <Row field="siteRates" label={t('siteRates')} hint={t('siteRatesHint')} help={t('siteRatesHelp')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-site-rates>
      {platforms.length === 0 ? <p className={css.empty}>{t('siteRatesEmpty')}</p> : null}
      {platforms.map(platform => {
        const entry = rates[platform]!
        const off = entry.minIntervalMs === 0 && (entry.maxIntervalMs ?? 0) === 0
        return <Item key={platform} data={platform} title={<code>{platform}</code>}
          badges={off ? <Badge tone="warning">{t('rateOff')}</Badge> : null}
          meta={off ? t('rateOffMeta') : `${entry.minIntervalMs}–${entry.maxIntervalMs ?? entry.minIntervalMs} ${t('rateUnit')}`}
          actions={<Btn disabled={disabled} onClick={() => setDialog({ platform })} data="rate-edit">{t('edit')}</Btn>} />
      })}
    </div>
    <div><Btn disabled={disabled} onClick={() => setDialog({})} data="rate-add">{t('rateAdd')}</Btn></div>
    {dialog ? <RateDialog key={dialog.platform ?? '\u0000new'} card={card} platform={dialog.platform} entry={dialog.platform ? rates[dialog.platform] : undefined} existing={platforms} disabled={disabled} onClose={() => setDialog(undefined)} /> : null}
  </Row>
}

function WarmRow({ card }: { card: Card }) {
  const { t } = card
  const { warm, disabled } = useRouting(card)
  const [idle, setIdle] = useState(String(warm.idleSeconds))
  const seconds = /^\d{1,5}$/.test(idle.trim()) ? Number(idle) : NaN
  const bad = !(seconds >= WARM_IDLE_MIN_SECONDS && seconds <= WARM_IDLE_MAX_SECONDS)
  return <Row field="warmTabs" label={t('warmTabs')} hint={t('warmTabsHint')} help={t('warmTabsHelp')} invalid={bad} problem={t('warmIdleInvalid')} labels={rowLabels(t)} wide>
    <Toggle label={t('warmTabsEnabled')} checked={warm.enabled} disabled={disabled} onChange={enabled => card.setWarmTabs({ enabled, idleSeconds: bad ? warm.idleSeconds : seconds })} />
    <UnitInput id="dsb-warm-idle" value={idle} unit={t('warmIdleUnit')} invalid={bad} disabled={disabled} ariaLabel={t('warmIdle')}
      onChange={text => { setIdle(text); const value = /^\d{1,5}$/.test(text.trim()) ? Number(text) : NaN; if (value >= WARM_IDLE_MIN_SECONDS && value <= WARM_IDLE_MAX_SECONDS) card.setWarmTabs({ enabled: warm.enabled, idleSeconds: value }) }} />
  </Row>
}

// -- login help: where to log in, and which platforms are not suggested ---------------------------------------------

function PageDialog(props: { card: Card; platform?: string; entry?: PageEntry; existing: readonly string[]; disabled: boolean; onClose: () => void }) {
  const { card, entry } = props
  const { t } = card
  const editing = props.platform !== undefined
  const [platform, setPlatform] = useState(props.platform ?? '')
  const [login, setLogin] = useState(entry?.loginUrl ?? '')
  const [register, setRegister] = useState(entry?.registerUrl ?? '')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const refused = editing || platform === '' ? undefined : helpPlatformProblem(platform, props.existing)
  const loginBad = pageUrlProblem(login)
  const registerBad = pageUrlProblem(register)
  const complete = (editing || (platform !== '' && !refused)) && !loginBad && !registerBad && (login.trim() !== '' || register.trim() !== '')
  const save = () => {
    if (!complete) return
    card.saveLoginPage(editing ? props.platform! : platform, { loginUrl: login, registerUrl: register })
    props.onClose()
  }
  return <Dialog open title={editing ? t('pageEdit') : t('pageNew')} closeLabel={t('close')} onClose={props.onClose}
    footer={<>
      {editing ? (confirmRemove
        ? <Btn danger disabled={props.disabled} onClick={() => { card.removeLoginPage(props.platform!); props.onClose() }} data="page-remove-confirm">{t('loginRemoveConfirm')}</Btn>
        : <Btn danger disabled={props.disabled} onClick={() => setConfirmRemove(true)} data="page-remove">{t('pageRemove')}</Btn>) : null}
      <Btn onClick={props.onClose} data="page-cancel">{t('cancel')}</Btn>
      <Btn primary disabled={!complete || props.disabled} onClick={save} data="page-save">{t('done')}</Btn>
    </>}>
    <Row id="dsb-page-platform" label={t('strategyPlatform')} hint={t('strategyPlatformHint')} invalid={!!refused} problem={refused ? t(refused) : undefined} labels={rowLabels(t)} wide>
      {editing ? <code>{props.platform}</code> : <TextInput id="dsb-page-platform" value={platform} invalid={!!refused} disabled={props.disabled} placeholder="zhihu" code onChange={setPlatform} />}
    </Row>
    <Row id="dsb-page-login" label={t('pageLogin')} hint={t('pageLoginHint')} invalid={loginBad} problem={t('pageUrlInvalid')} labels={rowLabels(t)} wide>
      <TextInput id="dsb-page-login" value={login} invalid={loginBad} disabled={props.disabled} placeholder="https://" code onChange={setLogin} />
    </Row>
    <Row id="dsb-page-register" label={t('pageRegister')} hint={t('pageRegisterHint')} invalid={registerBad} problem={t('pageUrlInvalid')} labels={rowLabels(t)} wide>
      <TextInput id="dsb-page-register" value={register} invalid={registerBad} disabled={props.disabled} placeholder="https://" code onChange={setRegister} />
    </Row>
  </Dialog>
}

function PageList({ card }: { card: Card }) {
  const { t } = card
  const pagesText = card.useBrowserSettings(snapshot => snapshot.jsonFields.loginPages?.text ?? '')
  const disabled = card.useBrowserSettings(snapshot => !snapshot.writable)
  const pages = parsePages(pagesText)
  const [dialog, setDialog] = useState<{ platform?: string } | undefined>()
  const platforms = Object.keys(pages).sort()
  return <Row field="loginPages" label={t('loginPages')} hint={t('loginPagesHint')} help={t('loginPagesHelp')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-login-pages>
      {platforms.length === 0 ? <p className={css.empty}>{t('loginPagesEmpty')}</p> : null}
      {platforms.map(platform => {
        const entry = pages[platform]!
        return <Item key={platform} data={platform} title={<code>{platform}</code>}
          meta={<>{entry.loginUrl ? <div>{t('pageLogin')}: <code>{entry.loginUrl}</code></div> : null}{entry.registerUrl ? <div>{t('pageRegister')}: <code>{entry.registerUrl}</code></div> : null}</>}
          actions={<Btn disabled={disabled} onClick={() => setDialog({ platform })} data="page-edit">{t('edit')}</Btn>} />
      })}
    </div>
    <div><Btn disabled={disabled} onClick={() => setDialog({})} data="page-add">{t('pageAdd')}</Btn></div>
    {dialog ? <PageDialog key={dialog.platform ?? '\u0000new'} card={card} platform={dialog.platform} entry={dialog.platform ? pages[dialog.platform] : undefined} existing={platforms} disabled={disabled} onClose={() => setDialog(undefined)} /> : null}
  </Row>
}

function MutedRow({ card }: { card: Card }) {
  const { t } = card
  const muted = parseMuted(card.useBrowserSettings(snapshot => snapshot.jsonFields.loginSuggestions?.text ?? ''))
  const disabled = card.useBrowserSettings(snapshot => !snapshot.writable)
  return <Row field="loginSuggestions" label={t('loginMuted')} hint={t('loginMutedHint')} labels={rowLabels(t)} wide>
    <Chips values={muted} disabled={disabled} placeholder="zhihu" addLabel={t('loginMuted')} removeLabel={t('remove')} onChange={card.setLoginMuted}
      check={(value, existing) => { const problem = helpPlatformProblem(value, existing); return problem ? t(problem) : undefined }} />
  </Row>
}

const STATE_LABEL: Record<string, 'loginStateReady' | 'loginStateNeedsLogin' | 'loginStateUnverified' | 'loginStateBlocked' | 'loginStateNone'> = {
  ready: 'loginStateReady', needs_login: 'loginStateNeedsLogin', unverified: 'loginStateUnverified', blocked: 'loginStateBlocked', unknown: 'loginStateNone',
}
const STATE_TONE: Record<string, Tone> = { ready: 'success', needs_login: 'warning', unverified: 'info', blocked: 'danger', unknown: 'outline' }

function ageText(card: Card, at: string): string {
  const age = relativeAge(at, Date.now())
  if (!age) return ''
  const { t } = card
  return age.unit === 'now' ? t('loginAgoNow') : fill(t(age.unit === 'minutes' ? 'loginAgoMinutes' : age.unit === 'hours' ? 'loginAgoHours' : 'loginAgoDays'), { n: age.n })
}

function PlatformLine({ card, profile, platform, viaStrategy }: { card: Card; profile: LoginProfileViewRow; platform: string; viaStrategy?: boolean }) {
  const { t } = card
  const key = checkKey(profile.id, platform)
  const row: LoginStatusRowView | undefined = profile.status.find(entry => entry.platform === platform && entry.action === 'search')
  const running = card.useLoginStatus(snapshot => snapshot.checking[key] === true)
  const answer = card.useLoginStatus(snapshot => snapshot.answers[key])
  const opening = card.useLoginStatus(snapshot => snapshot.opening[key] === true)
  const profileOpening = card.useLoginStatus(snapshot => Object.keys(snapshot.opening).some(other => other.startsWith(`${profile.id}|`)))
  const openAnswer = card.useLoginStatus(snapshot => snapshot.openAnswers[key])
  const mutedList = parseMuted(card.useBrowserSettings(snapshot => snapshot.jsonFields.loginSuggestions?.text ?? ''))
  const writable = card.useBrowserSettings(snapshot => snapshot.writable)
  const help = profile.help?.[platform]
  const state = row?.state ?? 'unknown'
  const label = row ? t(STATE_LABEL[state] ?? 'loginStateNone') : t('loginStateNone')
  const evidence = row?.evidence === 'checked' ? t('loginEvidenceChecked') : row?.evidence === 'probed' ? t('loginEvidenceProbed') : t('loginEvidenceObserved')
  const isMuted = mutedList.includes(platform)
  return <div className={css.item} data-dsb-login-platform={`${profile.id}.${platform}`}>
    <div className={css.itemMain}>
      <div className={css.itemTitle}><code>{platform}</code>{viaStrategy ? <> <Badge tone="outline">{t('loginViaStrategy')}</Badge></> : null} <Badge tone={row ? STATE_TONE[state] ?? 'outline' : 'outline'}>{label}</Badge>
        {row ? <span className={css.muted}> {ageText(card, row.at)} · {t('loginSource')}: {evidence}</span> : null}</div>
      {answer ? <div className={`${css.itemMeta} ${answer.ok ? '' : 'dsb-bad'}`} role="status" data-dsb-login-answer>{answer.message}</div> : null}
      {opening ? <div className={css.itemMeta} role="status" data-dsb-login-waiting>{fill(t('loginWaiting'), { profile: profile.label })}</div> : null}
      {openAnswer && !opening ? <div className={`${css.itemMeta} ${openAnswer.ok ? '' : 'dsb-bad'}`} role="status" data-dsb-login-open-answer {...openAnswer.result === 'opened' ? { 'data-dsb-login-opened': '' } : {}}>{openAnswer.message}</div> : null}
      {help && !help.canOpenLogin ? <div className={css.itemMeta} data-dsb-login-address>
        {help.loginUrl ? <>{t('loginAddress')}: <code data-dsb-login-url>{help.loginUrl}</code></> : t('loginNoAddress')}
        {help.registerUrl ? <> · {t('registerAddress')}: <code data-dsb-register-url>{help.registerUrl}</code></> : null}
      </div> : null}
    </div>
    <div className={css.itemActions}>
      {help?.canOpenLogin ? <Btn disabled={profileOpening} title={t('loginOpenTitle')} onClick={() => void card.openLogin(profile.id, platform)} data="login-open">{opening ? t('loginOpening') : t('loginOpen')}</Btn> : null}
      <Btn disabled={running} title={t('loginCheckTitle')} onClick={() => void card.checkLogin(profile.id, platform)} data="login-check">{running ? t('loginChecking') : t('loginCheck')}</Btn>
      <Toggle label={t('loginMute')} checked={isMuted} disabled={!writable} onChange={next => card.setLoginMuted(next ? [...mutedList.filter(id => id !== platform), platform] : mutedList.filter(id => id !== platform))} />
    </div>
  </div>
}

/** The platforms used with one login file: one line per platform, the newer of its search and read rows. */
function AuthLoginBlock({ card, login }: { card: Card; login: AuthLoginViewRow }) {
  const { t } = card
  return <div className={css.stack} data-dsb-login-status-auth={login.id}>
    <SubHead>{t('loginFile')} <code>{login.id}</code></SubHead>
    {login.platforms.map(platform => {
      const row = login.status.filter(entry => entry.platform === platform).sort((a, b) => b.at.localeCompare(a.at))[0]
      const state = row?.state ?? 'unknown'
      return <div key={platform} className={css.item} data-dsb-login-platform={`auth:${login.id}.${platform}`}>
        <div className={css.itemMain}>
          <div className={css.itemTitle}><code>{platform}</code> <Badge tone={row ? STATE_TONE[state] ?? 'outline' : 'outline'}>{row ? t(STATE_LABEL[state] ?? 'loginStateNone') : t('loginStateNone')}</Badge>
            {row ? <span className={css.muted}> {ageText(card, row.at)}</span> : null}</div>
        </div>
      </div>
    })}
  </div>
}

function StatusRows({ card }: { card: Card }) {
  const { t } = card
  const state = card.useLoginStatus(snapshot => snapshot)
  const changes = card.useBrowserSettings(snapshot => snapshot.changes)
  const view = state.view
  const opencliOn = card.useBrowserSettings(snapshot => snapshot.fields.opencliEnabled.text !== 'false')
  const connected = (value: 'yes' | 'no' | 'unknown') => !opencliOn ? { tone: 'outline' as Tone, text: t('loginConnectedOff') } : value === 'yes' ? { tone: 'success' as Tone, text: t('loginConnectedYes') } : value === 'no' ? { tone: 'warning' as Tone, text: t('loginConnectedNo') } : { tone: 'outline' as Tone, text: t('loginConnectedUnknown') }
  return <Row label={t('loginStatus')} hint={t('loginStatusHint')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-login-status>
      {state.loading && !view ? <p className={css.empty}>{t('loginStatusLoading')}</p> : null}
      {state.failed && !view ? <p className={css.empty}>{t('loginStatusUnavailable')}</p> : null}
      {view && view.profiles.length === 0 && !view.authLogins?.length ? <p className={css.empty}>{t('loginStatusEmpty')}</p> : null}
      {view?.profiles.map(profile => {
        const link = connected(profile.connected)
        return <div key={profile.id} className={css.stack} data-dsb-login-status-profile={profile.id}>
          <SubHead>{profile.label} <code>{profile.id}</code> · OpenCLI: <code>{profile.opencliProfile ?? t('loginOpencliDefault')}</code> <Badge tone={link.tone}>{link.text}</Badge>{profile.default ? <> <Badge tone="info">{t('defaultLoginProfile')}</Badge></> : null}</SubHead>
          {profile.platforms.length === 0 && !profile.strategyPlatforms?.length ? <p className={css.empty}>{t('loginNoPlatforms')}</p> : null}
          {profile.platforms.map(platform => <PlatformLine key={platform} card={card} profile={profile} platform={platform} />)}
          {(profile.strategyPlatforms ?? []).map(platform => <PlatformLine key={`strategy:${platform}`} card={card} profile={profile} platform={platform} viaStrategy />)}
        </div>
      })}
      {view?.authLogins?.map(login => <AuthLoginBlock key={login.id} card={card} login={login} />)}
    </div>
    {changes.some(field => field === 'loginProfiles' || field === 'defaultLoginProfile') ? <p className={css.rowHint} role="note">{t('loginUnsaved')}</p> : null}
    <div><Btn onClick={card.refreshLoginStatus} data="login-refresh">{t('loginRefresh')}</Btn></div>
  </Row>
}

export function LoginGroup({ card }: { card: Card }) {
  const { t } = card
  const count = useOverriddenCount(card, [...LOGIN_FIELDS, 'loginProfiles'])
  return <Group id="login" title={t('groupLogin')} summary={t('groupLoginSub')} badges={count ? <Badge tone="info">{fill(t('overriddenCount'), { n: count })}</Badge> : null}>
    <ProfileList card={card} />
    <DefaultRow card={card} />
    <StrategyList card={card} />
    <ScopeRow card={card} />
    <RateList card={card} />
    <WarmRow card={card} />
    <PageList card={card} />
    <MutedRow card={card} />
    <StatusRows card={card} />
  </Group>
}
