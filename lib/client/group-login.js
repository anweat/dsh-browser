import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * "OpenCLI login profiles": which Chrome profile (as OpenCLI knows it) each platform search runs in, which one is the
 * default, and what the plugin has seen of each profile's logins. Not the storageState profiles of the access group.
 *
 * The profile list is a list with a dialog, staged like every other control; the status list below it reads the
 * plugin's answer (`loginProfiles`) and offers a per-platform "Check" that runs only when pressed.
 * @module dsh-browser/client/group-login
 */
import { useState } from 'react';
import { loginIdProblem, loginLabelProblem, loginOpencliProblem, loginPlatformProblem, parseLoginProfiles, relativeAge } from "./login-profiles-form.js";
import { LOGIN_STRATEGY_MAX_PROFILES, SITE_RATE_DEFAULT, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS, parseRates, parseScope, parseStrategies, parseWarm, rateFromText, rateProblem, routingPlatformProblem, routingProfileProblem } from "./login-routing-form.js";
import { LOGIN_MAX_PROFILES } from "./login-profiles-form.js";
import { checkKey } from "./login-status-client.js";
import { controlId, fill, rowLabels, useField, useOverriddenCount } from "./field-rows.js";
import { styles as css } from "./styles.js";
import { Badge, Btn, Chips, Dialog, Group, Item, Row, Select, SubHead, TextInput, Toggle, UnitInput } from "./ui-kit.js";
export const LOGIN_FIELDS = ['defaultLoginProfile', 'loginStrategies', 'loginScope', 'siteRates', 'warmTabs'];
function useStaged(card) {
    const text = card.useBrowserSettings(snapshot => snapshot.jsonFields.loginProfiles?.text ?? '');
    const disabled = card.useBrowserSettings(snapshot => !snapshot.writable);
    const profiles = parseLoginProfiles(text);
    return { profiles, ids: Object.keys(profiles).sort(), disabled };
}
function LoginDialog(props) {
    const { card, entry } = props;
    const { t } = card;
    const editing = props.id !== undefined;
    const [id, setId] = useState(props.id ?? '');
    const [label, setLabel] = useState(entry?.label ?? '');
    const [opencli, setOpencli] = useState(entry?.opencliProfile ?? '');
    const [platforms, setPlatforms] = useState(entry?.platforms ?? []);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const idRefused = editing || id === '' ? undefined : loginIdProblem(id, props.existing);
    const labelBad = label !== '' && loginLabelProblem(label);
    const opencliBad = loginOpencliProblem(opencli);
    const complete = (editing || (id !== '' && !idRefused)) && label.trim() !== '' && !labelBad && !opencliBad;
    const save = () => {
        if (!complete)
            return;
        card.saveLoginProfile(editing ? props.id : id, { label, ...opencli.trim() ? { opencliProfile: opencli } : {}, platforms });
        props.onClose();
    };
    return _jsxs(Dialog, { open: true, title: editing ? t('loginEdit') : t('loginNew'), closeLabel: t('close'), onClose: props.onClose, footer: _jsxs(_Fragment, { children: [editing ? (confirmRemove
                    ? _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => { card.removeLoginProfile(props.id); props.onClose(); }, data: "login-remove-confirm", children: t('loginRemoveConfirm') })
                    : _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => setConfirmRemove(true), data: "login-remove", children: t('loginRemove') })) : null, _jsx(Btn, { onClick: props.onClose, data: "login-cancel", children: t('cancel') }), _jsx(Btn, { primary: true, disabled: !complete || props.disabled, onClick: save, data: "login-save", children: t('done') })] }), children: [confirmRemove ? _jsx("p", { className: css.rowHint, role: "note", children: t('loginRemoveNote') }) : null, _jsx(Row, { id: "dsb-login-id", label: t('loginId'), hint: t('loginIdHint'), invalid: !!idRefused, problem: idRefused ? t(idRefused) : undefined, labels: rowLabels(t), wide: true, children: editing ? _jsx("code", { children: props.id }) : _jsx(TextInput, { id: "dsb-login-id", value: id, invalid: !!idRefused, disabled: props.disabled, placeholder: "work", code: true, onChange: setId }) }), _jsx(Row, { id: "dsb-login-label", label: t('loginLabel'), hint: t('loginLabelHint'), invalid: labelBad, problem: t('loginLabelInvalid'), labels: rowLabels(t), wide: true, children: _jsx(TextInput, { id: "dsb-login-label", value: label, invalid: labelBad, disabled: props.disabled, placeholder: "Work Chrome", onChange: setLabel }) }), _jsx(Row, { id: "dsb-login-opencli", label: t('loginOpencli'), hint: t('loginOpencliHint'), invalid: opencliBad, problem: t('loginOpencliInvalid'), labels: rowLabels(t), wide: true, children: _jsx(TextInput, { id: "dsb-login-opencli", value: opencli, invalid: opencliBad, disabled: props.disabled, placeholder: t('loginOpencliDefault'), code: true, onChange: setOpencli }) }), _jsx(Row, { id: "dsb-login-platforms", label: t('loginPlatforms'), hint: t('loginPlatformsHint'), labels: rowLabels(t), wide: true, children: _jsx(Chips, { id: "dsb-login-platforms", values: platforms, disabled: props.disabled, placeholder: "zhihu", addLabel: t('loginPlatforms'), removeLabel: t('remove'), onChange: setPlatforms, check: (value, existing) => { const refused = loginPlatformProblem(value, existing); return refused ? t(refused) : undefined; } }) })] });
}
function ProfileList({ card }) {
    const { t } = card;
    const { profiles, ids, disabled } = useStaged(card);
    const [dialog, setDialog] = useState();
    return _jsxs(Row, { field: "loginProfiles", label: t('loginProfiles'), hint: t('loginProfilesHint'), help: t('loginProfilesHelp'), labels: rowLabels(t), wide: true, children: [_jsxs("div", { className: css.list, "data-dsb-login-profiles": true, children: [ids.length === 0 ? _jsx("p", { className: css.empty, children: t('loginProfilesEmpty') }) : null, ids.map(id => {
                        const entry = profiles[id];
                        return _jsx(Item, { data: id, title: _jsxs(_Fragment, { children: [_jsx("strong", { children: entry.label || id }), " ", _jsx("code", { children: id })] }), badges: _jsx(Badge, { tone: "neutral", children: fill(t('loginPlatformsCount'), { n: entry.platforms.length }) }), meta: _jsxs(_Fragment, { children: ["OpenCLI: ", _jsx("code", { children: entry.opencliProfile ?? t('loginOpencliDefault') }), entry.platforms.length ? ` · ${entry.platforms.join(', ')}` : ` · ${t('loginNoPlatforms')}`] }), actions: _jsx(Btn, { disabled: disabled, onClick: () => setDialog({ id }), data: "login-edit", children: t('edit') }) }, id);
                    })] }), _jsx("div", { children: _jsx(Btn, { disabled: disabled, onClick: () => setDialog({}), data: "login-add", children: t('loginAdd') }) }), dialog ? _jsx(LoginDialog, { card: card, id: dialog.id, entry: dialog.id ? profiles[dialog.id] : undefined, existing: ids, disabled: disabled, onClose: () => setDialog(undefined) }, dialog.id ?? '\u0000new') : null] });
}
function DefaultRow({ card }) {
    const { t } = card;
    const { ids } = useStaged(card);
    const field = useField(card, 'defaultLoginProfile');
    const id = controlId('defaultLoginProfile');
    const current = field.state.text;
    const missing = current !== '' && !ids.includes(current);
    return _jsx(Row, { field: "defaultLoginProfile", id: id, label: t('defaultLoginProfile'), hint: t('defaultLoginProfileHint'), overridden: field.state.overridden, invalid: field.state.invalid || missing, problem: missing ? `${current} ${t('defaultLoginProfileMissing')}` : t('invalid'), disabled: field.disabled, labels: rowLabels(t), onReset: field.reset, children: _jsx(Select, { id: id, value: current === '' ? '__none__' : current, muted: !field.state.overridden, invalid: missing, disabled: field.disabled, options: [{ value: '__none__', label: t('defaultLoginProfileNone') }, ...ids.map(entry => ({ value: entry, label: entry }))], onChange: value => field.edit(value === '__none__' ? '' : value) }) });
}
// -- routing: strategies, scope, site rates, warm tabs -------------------------------------------------------------
function useRouting(card) {
    const read = (name) => card.useBrowserSettings(snapshot => snapshot.jsonFields[name]?.text ?? '');
    const disabled = card.useBrowserSettings(snapshot => !snapshot.writable);
    return { strategies: parseStrategies(read('loginStrategies')), scope: parseScope(read('loginScope')), rates: parseRates(read('siteRates')), warm: parseWarm(read('warmTabs')), disabled };
}
function StrategyDialog(props) {
    const { card, entry } = props;
    const { t } = card;
    const editing = props.platform !== undefined;
    const [platform, setPlatform] = useState(props.platform ?? '');
    const [mode, setMode] = useState(entry?.mode ?? 'failover');
    const [profiles, setProfiles] = useState(entry?.profiles ?? []);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const refused = editing || platform === '' ? undefined : routingPlatformProblem(platform, props.existing);
    const complete = (editing || (platform !== '' && !refused)) && profiles.length >= 1;
    const save = () => {
        if (!complete)
            return;
        card.saveLoginStrategy(editing ? props.platform : platform, { mode, profiles });
        props.onClose();
    };
    return _jsxs(Dialog, { open: true, title: editing ? t('strategyEdit') : t('strategyNew'), closeLabel: t('close'), onClose: props.onClose, footer: _jsxs(_Fragment, { children: [editing ? (confirmRemove
                    ? _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => { card.removeLoginStrategy(props.platform); props.onClose(); }, data: "strategy-remove-confirm", children: t('loginRemoveConfirm') })
                    : _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => setConfirmRemove(true), data: "strategy-remove", children: t('strategyRemove') })) : null, _jsx(Btn, { onClick: props.onClose, data: "strategy-cancel", children: t('cancel') }), _jsx(Btn, { primary: true, disabled: !complete || props.disabled, onClick: save, data: "strategy-save", children: t('done') })] }), children: [_jsx(Row, { id: "dsb-strategy-platform", label: t('strategyPlatform'), hint: t('strategyPlatformHint'), invalid: !!refused, problem: refused ? t(refused) : undefined, labels: rowLabels(t), wide: true, children: editing ? _jsx("code", { children: props.platform }) : _jsx(TextInput, { id: "dsb-strategy-platform", value: platform, invalid: !!refused, disabled: props.disabled, placeholder: "zhihu", code: true, onChange: setPlatform }) }), _jsx(Row, { id: "dsb-strategy-mode", label: t('strategyMode'), hint: t(mode === 'fixed' ? 'strategyModeFixedHint' : 'strategyModeFailoverHint'), labels: rowLabels(t), wide: true, children: _jsx(Select, { id: "dsb-strategy-mode", value: mode, disabled: props.disabled, options: [{ value: 'fixed', label: t('strategyModeFixed') }, { value: 'failover', label: t('strategyModeFailover') }], onChange: value => setMode(value === 'fixed' ? 'fixed' : 'failover') }) }), _jsx(Row, { id: "dsb-strategy-profiles", label: t('strategyProfiles'), hint: t('strategyProfilesHint'), labels: rowLabels(t), wide: true, children: _jsx(Chips, { id: "dsb-strategy-profiles", values: profiles, disabled: props.disabled, placeholder: props.known[0] ?? 'work', addLabel: t('strategyProfiles'), removeLabel: t('remove'), onChange: setProfiles, check: (value, existing) => { const problem = routingProfileProblem(value, props.known, existing, LOGIN_STRATEGY_MAX_PROFILES); return problem ? t(problem) : undefined; } }) }), _jsx("p", { className: css.rowHint, role: "note", children: t('strategyNoRisk') })] });
}
function StrategyList({ card }) {
    const { t } = card;
    const { strategies, disabled } = useRouting(card);
    const { ids: known } = useStaged(card);
    const [dialog, setDialog] = useState();
    const platforms = Object.keys(strategies).sort();
    return _jsxs(Row, { field: "loginStrategies", label: t('loginStrategies'), hint: t('loginStrategiesHint'), help: t('loginStrategiesHelp'), labels: rowLabels(t), wide: true, children: [_jsxs("div", { className: css.list, "data-dsb-login-strategies": true, children: [platforms.length === 0 ? _jsx("p", { className: css.empty, children: t('loginStrategiesEmpty') }) : null, platforms.map(platform => {
                        const entry = strategies[platform];
                        return _jsx(Item, { data: platform, title: _jsx("code", { children: platform }), badges: _jsx(Badge, { tone: "info", children: t(entry.mode === 'fixed' ? 'strategyModeFixed' : 'strategyModeFailover') }), meta: entry.profiles.map((id, index) => `${index + 1}. ${id}`).join('  '), actions: _jsx(Btn, { disabled: disabled, onClick: () => setDialog({ platform }), data: "strategy-edit", children: t('edit') }) }, platform);
                    })] }), _jsx("div", { children: _jsx(Btn, { disabled: disabled || known.length === 0, onClick: () => setDialog({}), data: "strategy-add", children: t('strategyAdd') }) }), dialog ? _jsx(StrategyDialog, { card: card, platform: dialog.platform, entry: dialog.platform ? strategies[dialog.platform] : undefined, existing: platforms, known: known, disabled: disabled, onClose: () => setDialog(undefined) }, dialog.platform ?? '\u0000new') : null] });
}
function ScopeRow({ card }) {
    const { t } = card;
    const { scope, disabled } = useRouting(card);
    const { ids: known } = useStaged(card);
    return _jsxs(Row, { field: "loginScope", label: t('loginScope'), hint: t('loginScopeHint'), help: t('loginScopeHelp'), labels: rowLabels(t), wide: true, children: [_jsx(Chips, { values: scope, disabled: disabled, placeholder: known[0] ?? 'work', addLabel: t('loginScope'), removeLabel: t('remove'), onChange: card.setLoginScope, check: (value, existing) => { const problem = routingProfileProblem(value, known, existing, LOGIN_MAX_PROFILES); return problem ? t(problem) : undefined; } }), _jsx("p", { className: css.rowHint, role: "note", "data-dsb-scope-line": true, children: scope.length ? `${t('loginScopeLine')}${scope.join('、')}` : t('loginScopeNone') })] });
}
function RateDialog(props) {
    const { card, entry } = props;
    const { t } = card;
    const editing = props.platform !== undefined;
    const [platform, setPlatform] = useState(props.platform ?? '');
    const [min, setMin] = useState(entry ? String(entry.minIntervalMs) : String(SITE_RATE_DEFAULT.minIntervalMs));
    const [max, setMax] = useState(entry?.maxIntervalMs !== undefined ? String(entry.maxIntervalMs) : entry ? '' : String(SITE_RATE_DEFAULT.maxIntervalMs));
    const [confirmRemove, setConfirmRemove] = useState(false);
    const refused = editing || platform === '' ? undefined : routingPlatformProblem(platform, props.existing);
    const problem = rateProblem(min, max);
    const complete = (editing || (platform !== '' && !refused)) && !problem;
    const save = () => {
        const rate = rateFromText(min, max);
        if (!complete || !rate)
            return;
        card.saveSiteRate(editing ? props.platform : platform, rate);
        props.onClose();
    };
    const unit = t('rateUnit');
    return _jsxs(Dialog, { open: true, title: editing ? t('rateEdit') : t('rateNew'), closeLabel: t('close'), onClose: props.onClose, footer: _jsxs(_Fragment, { children: [editing ? (confirmRemove
                    ? _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => { card.removeSiteRate(props.platform); props.onClose(); }, data: "rate-remove-confirm", children: t('loginRemoveConfirm') })
                    : _jsx(Btn, { danger: true, disabled: props.disabled, onClick: () => setConfirmRemove(true), data: "rate-remove", children: t('rateRemove') })) : null, _jsx(Btn, { onClick: props.onClose, data: "rate-cancel", children: t('cancel') }), _jsx(Btn, { primary: true, disabled: !complete || props.disabled, onClick: save, data: "rate-save", children: t('done') })] }), children: [_jsx(Row, { id: "dsb-rate-platform", label: t('strategyPlatform'), hint: t('strategyPlatformHint'), invalid: !!refused, problem: refused ? t(refused) : undefined, labels: rowLabels(t), wide: true, children: editing ? _jsx("code", { children: props.platform }) : _jsx(TextInput, { id: "dsb-rate-platform", value: platform, invalid: !!refused, disabled: props.disabled, placeholder: "zhihu", code: true, onChange: setPlatform }) }), _jsx(Row, { id: "dsb-rate-min", label: t('rateMin'), hint: t('rateMinHint'), invalid: problem === 'rateMinInvalid', problem: problem === 'rateMinInvalid' ? t('rateMinInvalid') : undefined, labels: rowLabels(t), wide: true, children: _jsx(UnitInput, { id: "dsb-rate-min", value: min, unit: unit, invalid: problem === 'rateMinInvalid', disabled: props.disabled, onChange: setMin }) }), _jsx(Row, { id: "dsb-rate-max", label: t('rateMax'), hint: t('rateMaxHint'), invalid: problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin', problem: problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin' ? t(problem) : undefined, labels: rowLabels(t), wide: true, children: _jsx(UnitInput, { id: "dsb-rate-max", value: max, unit: unit, invalid: problem === 'rateMaxInvalid' || problem === 'rateMaxBelowMin', disabled: props.disabled, onChange: setMax }) })] });
}
function RateList({ card }) {
    const { t } = card;
    const { rates, disabled } = useRouting(card);
    const [dialog, setDialog] = useState();
    const platforms = Object.keys(rates).sort();
    return _jsxs(Row, { field: "siteRates", label: t('siteRates'), hint: t('siteRatesHint'), help: t('siteRatesHelp'), labels: rowLabels(t), wide: true, children: [_jsxs("div", { className: css.list, "data-dsb-site-rates": true, children: [platforms.length === 0 ? _jsx("p", { className: css.empty, children: t('siteRatesEmpty') }) : null, platforms.map(platform => {
                        const entry = rates[platform];
                        const off = entry.minIntervalMs === 0 && (entry.maxIntervalMs ?? 0) === 0;
                        return _jsx(Item, { data: platform, title: _jsx("code", { children: platform }), badges: off ? _jsx(Badge, { tone: "warning", children: t('rateOff') }) : null, meta: off ? t('rateOffMeta') : `${entry.minIntervalMs}–${entry.maxIntervalMs ?? entry.minIntervalMs} ${t('rateUnit')}`, actions: _jsx(Btn, { disabled: disabled, onClick: () => setDialog({ platform }), data: "rate-edit", children: t('edit') }) }, platform);
                    })] }), _jsx("div", { children: _jsx(Btn, { disabled: disabled, onClick: () => setDialog({}), data: "rate-add", children: t('rateAdd') }) }), dialog ? _jsx(RateDialog, { card: card, platform: dialog.platform, entry: dialog.platform ? rates[dialog.platform] : undefined, existing: platforms, disabled: disabled, onClose: () => setDialog(undefined) }, dialog.platform ?? '\u0000new') : null] });
}
function WarmRow({ card }) {
    const { t } = card;
    const { warm, disabled } = useRouting(card);
    const [idle, setIdle] = useState(String(warm.idleSeconds));
    const seconds = /^\d{1,5}$/.test(idle.trim()) ? Number(idle) : NaN;
    const bad = !(seconds >= WARM_IDLE_MIN_SECONDS && seconds <= WARM_IDLE_MAX_SECONDS);
    return _jsxs(Row, { field: "warmTabs", label: t('warmTabs'), hint: t('warmTabsHint'), help: t('warmTabsHelp'), invalid: bad, problem: t('warmIdleInvalid'), labels: rowLabels(t), wide: true, children: [_jsx(Toggle, { label: t('warmTabsEnabled'), checked: warm.enabled, disabled: disabled, onChange: enabled => card.setWarmTabs({ enabled, idleSeconds: bad ? warm.idleSeconds : seconds }) }), _jsx(UnitInput, { id: "dsb-warm-idle", value: idle, unit: t('warmIdleUnit'), invalid: bad, disabled: disabled, ariaLabel: t('warmIdle'), onChange: text => { setIdle(text); const value = /^\d{1,5}$/.test(text.trim()) ? Number(text) : NaN; if (value >= WARM_IDLE_MIN_SECONDS && value <= WARM_IDLE_MAX_SECONDS)
                    card.setWarmTabs({ enabled: warm.enabled, idleSeconds: value }); } })] });
}
const STATE_LABEL = {
    ready: 'loginStateReady', needs_login: 'loginStateNeedsLogin', unverified: 'loginStateUnverified', blocked: 'loginStateBlocked', unknown: 'loginStateNone',
};
const STATE_TONE = { ready: 'success', needs_login: 'warning', unverified: 'info', blocked: 'danger', unknown: 'outline' };
function ageText(card, at) {
    const age = relativeAge(at, Date.now());
    if (!age)
        return '';
    const { t } = card;
    return age.unit === 'now' ? t('loginAgoNow') : fill(t(age.unit === 'minutes' ? 'loginAgoMinutes' : age.unit === 'hours' ? 'loginAgoHours' : 'loginAgoDays'), { n: age.n });
}
function PlatformLine({ card, profile, platform, viaStrategy }) {
    const { t } = card;
    const key = checkKey(profile.id, platform);
    const row = profile.status.find(entry => entry.platform === platform && entry.action === 'search');
    const running = card.useLoginStatus(snapshot => snapshot.checking[key] === true);
    const answer = card.useLoginStatus(snapshot => snapshot.answers[key]);
    const state = row?.state ?? 'unknown';
    const label = row ? t(STATE_LABEL[state] ?? 'loginStateNone') : t('loginStateNone');
    return _jsxs("div", { className: css.item, "data-dsb-login-platform": `${profile.id}.${platform}`, children: [_jsxs("div", { className: css.itemMain, children: [_jsxs("div", { className: css.itemTitle, children: [_jsx("code", { children: platform }), viaStrategy ? _jsxs(_Fragment, { children: [" ", _jsx(Badge, { tone: "outline", children: t('loginViaStrategy') })] }) : null, " ", _jsx(Badge, { tone: row ? STATE_TONE[state] ?? 'outline' : 'outline', children: label }), row ? _jsxs("span", { className: css.muted, children: [" ", ageText(card, row.at), " \u00B7 ", t('loginSource'), ": ", row.evidence === 'checked' ? t('loginEvidenceChecked') : t('loginEvidenceObserved')] }) : null] }), answer ? _jsx("div", { className: `${css.itemMeta} ${answer.ok ? '' : 'dsb-bad'}`, role: "status", "data-dsb-login-answer": true, children: answer.message }) : null] }), _jsx("div", { className: css.itemActions, children: _jsx(Btn, { disabled: running, title: t('loginCheckTitle'), onClick: () => void card.checkLogin(profile.id, platform), data: "login-check", children: running ? t('loginChecking') : t('loginCheck') }) })] });
}
function StatusRows({ card }) {
    const { t } = card;
    const state = card.useLoginStatus(snapshot => snapshot);
    const changes = card.useBrowserSettings(snapshot => snapshot.changes);
    const view = state.view;
    const connected = (value) => value === 'yes' ? { tone: 'success', text: t('loginConnectedYes') } : value === 'no' ? { tone: 'warning', text: t('loginConnectedNo') } : { tone: 'outline', text: t('loginConnectedUnknown') };
    return _jsxs(Row, { label: t('loginStatus'), hint: t('loginStatusHint'), labels: rowLabels(t), wide: true, children: [_jsxs("div", { className: css.list, "data-dsb-login-status": true, children: [state.loading && !view ? _jsx("p", { className: css.empty, children: t('loginStatusLoading') }) : null, state.failed && !view ? _jsx("p", { className: css.empty, children: t('loginStatusUnavailable') }) : null, view && view.profiles.length === 0 ? _jsx("p", { className: css.empty, children: t('loginStatusEmpty') }) : null, view?.profiles.map(profile => {
                        const link = connected(profile.connected);
                        return _jsxs("div", { className: css.stack, "data-dsb-login-status-profile": profile.id, children: [_jsxs(SubHead, { children: [profile.label, " ", _jsx("code", { children: profile.id }), " \u00B7 OpenCLI: ", _jsx("code", { children: profile.opencliProfile ?? t('loginOpencliDefault') }), " ", _jsx(Badge, { tone: link.tone, children: link.text }), profile.default ? _jsxs(_Fragment, { children: [" ", _jsx(Badge, { tone: "info", children: t('defaultLoginProfile') })] }) : null] }), profile.platforms.length === 0 && !profile.strategyPlatforms?.length ? _jsx("p", { className: css.empty, children: t('loginNoPlatforms') }) : null, profile.platforms.map(platform => _jsx(PlatformLine, { card: card, profile: profile, platform: platform }, platform)), (profile.strategyPlatforms ?? []).map(platform => _jsx(PlatformLine, { card: card, profile: profile, platform: platform, viaStrategy: true }, `strategy:${platform}`))] }, profile.id);
                    })] }), changes.some(field => field === 'loginProfiles' || field === 'defaultLoginProfile') ? _jsx("p", { className: css.rowHint, role: "note", children: t('loginUnsaved') }) : null, _jsx("div", { children: _jsx(Btn, { onClick: card.refreshLoginStatus, data: "login-refresh", children: t('loginRefresh') }) })] });
}
export function LoginGroup({ card }) {
    const { t } = card;
    const count = useOverriddenCount(card, [...LOGIN_FIELDS, 'loginProfiles']);
    return _jsxs(Group, { id: "login", title: t('groupLogin'), summary: t('groupLoginSub'), badges: count ? _jsx(Badge, { tone: "info", children: fill(t('overriddenCount'), { n: count }) }) : null, children: [_jsx(ProfileList, { card: card }), _jsx(DefaultRow, { card: card }), _jsx(StrategyList, { card: card }), _jsx(ScopeRow, { card: card }), _jsx(RateList, { card: card }), _jsx(WarmRow, { card: card }), _jsx(StatusRows, { card: card })] });
}
//# sourceMappingURL=group-login.js.map