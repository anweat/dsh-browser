/**
 * "OpenCLI login profiles": which Chrome profile (as OpenCLI knows it) each platform search runs in, which one is the
 * default, and what the plugin has seen of each profile's logins. Not the storageState profiles of the access group.
 *
 * The profile list is a list with a dialog, staged like every other control; the status list below it reads the
 * plugin's answer (`loginProfiles`) and offers a per-platform "Check" that runs only when pressed.
 * @module dsh-browser/client/group-login
 */

import { useState } from 'react'
import { loginIdProblem, loginLabelProblem, loginOpencliProblem, loginPlatformProblem, parseLoginProfiles, relativeAge, type LoginProfileEntry } from './login-profiles-form.ts'
import { checkKey, type LoginProfileViewRow, type LoginStatusRowView } from './login-status-client.ts'
import { controlId, fill, rowLabels, useField, useOverriddenCount, type Card } from './field-rows.tsx'
import { styles as css } from './styles.ts'
import { Badge, Btn, Chips, Dialog, Group, Item, Row, Select, SubHead, TextInput, type Tone } from './ui-kit.tsx'

export const LOGIN_FIELDS = ['defaultLoginProfile'] as const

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

function PlatformLine({ card, profile, platform }: { card: Card; profile: LoginProfileViewRow; platform: string }) {
  const { t } = card
  const key = checkKey(profile.id, platform)
  const row: LoginStatusRowView | undefined = profile.status.find(entry => entry.platform === platform && entry.action === 'search')
  const running = card.useLoginStatus(snapshot => snapshot.checking[key] === true)
  const answer = card.useLoginStatus(snapshot => snapshot.answers[key])
  const state = row?.state ?? 'unknown'
  const label = row ? t(STATE_LABEL[state] ?? 'loginStateNone') : t('loginStateNone')
  return <div className={css.item} data-dsb-login-platform={`${profile.id}.${platform}`}>
    <div className={css.itemMain}>
      <div className={css.itemTitle}><code>{platform}</code> <Badge tone={row ? STATE_TONE[state] ?? 'outline' : 'outline'}>{label}</Badge>
        {row ? <span className={css.muted}> {ageText(card, row.at)} · {t('loginSource')}: {row.evidence === 'checked' ? t('loginEvidenceChecked') : t('loginEvidenceObserved')}</span> : null}</div>
      {answer ? <div className={`${css.itemMeta} ${answer.ok ? '' : 'dsb-bad'}`} role="status" data-dsb-login-answer>{answer.message}</div> : null}
    </div>
    <div className={css.itemActions}>
      <Btn disabled={running} title={t('loginCheckTitle')} onClick={() => void card.checkLogin(profile.id, platform)} data="login-check">{running ? t('loginChecking') : t('loginCheck')}</Btn>
    </div>
  </div>
}

function StatusRows({ card }: { card: Card }) {
  const { t } = card
  const state = card.useLoginStatus(snapshot => snapshot)
  const changes = card.useBrowserSettings(snapshot => snapshot.changes)
  const view = state.view
  const connected = (value: 'yes' | 'no' | 'unknown') => value === 'yes' ? { tone: 'success' as Tone, text: t('loginConnectedYes') } : value === 'no' ? { tone: 'warning' as Tone, text: t('loginConnectedNo') } : { tone: 'outline' as Tone, text: t('loginConnectedUnknown') }
  return <Row label={t('loginStatus')} hint={t('loginStatusHint')} labels={rowLabels(t)} wide>
    <div className={css.list} data-dsb-login-status>
      {state.loading && !view ? <p className={css.empty}>{t('loginStatusLoading')}</p> : null}
      {state.failed && !view ? <p className={css.empty}>{t('loginStatusUnavailable')}</p> : null}
      {view && view.profiles.length === 0 ? <p className={css.empty}>{t('loginStatusEmpty')}</p> : null}
      {view?.profiles.map(profile => {
        const link = connected(profile.connected)
        return <div key={profile.id} className={css.stack} data-dsb-login-status-profile={profile.id}>
          <SubHead>{profile.label} <code>{profile.id}</code> · OpenCLI: <code>{profile.opencliProfile ?? t('loginOpencliDefault')}</code> <Badge tone={link.tone}>{link.text}</Badge>{profile.default ? <> <Badge tone="info">{t('defaultLoginProfile')}</Badge></> : null}</SubHead>
          {profile.platforms.length === 0 ? <p className={css.empty}>{t('loginNoPlatforms')}</p> : profile.platforms.map(platform => <PlatformLine key={platform} card={card} profile={profile} platform={platform} />)}
        </div>
      })}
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
    <StatusRows card={card} />
  </Group>
}
