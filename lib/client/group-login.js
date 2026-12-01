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
import { checkKey } from "./login-status-client.js";
import { controlId, fill, rowLabels, useField, useOverriddenCount } from "./field-rows.js";
import { styles as css } from "./styles.js";
import { Badge, Btn, Chips, Dialog, Group, Item, Row, Select, SubHead, TextInput } from "./ui-kit.js";
export const LOGIN_FIELDS = ['defaultLoginProfile'];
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
function PlatformLine({ card, profile, platform }) {
    const { t } = card;
    const key = checkKey(profile.id, platform);
    const row = profile.status.find(entry => entry.platform === platform && entry.action === 'search');
    const running = card.useLoginStatus(snapshot => snapshot.checking[key] === true);
    const answer = card.useLoginStatus(snapshot => snapshot.answers[key]);
    const state = row?.state ?? 'unknown';
    const label = row ? t(STATE_LABEL[state] ?? 'loginStateNone') : t('loginStateNone');
    return _jsxs("div", { className: css.item, "data-dsb-login-platform": `${profile.id}.${platform}`, children: [_jsxs("div", { className: css.itemMain, children: [_jsxs("div", { className: css.itemTitle, children: [_jsx("code", { children: platform }), " ", _jsx(Badge, { tone: row ? STATE_TONE[state] ?? 'outline' : 'outline', children: label }), row ? _jsxs("span", { className: css.muted, children: [" ", ageText(card, row.at), " \u00B7 ", t('loginSource'), ": ", row.evidence === 'checked' ? t('loginEvidenceChecked') : t('loginEvidenceObserved')] }) : null] }), answer ? _jsx("div", { className: `${css.itemMeta} ${answer.ok ? '' : 'dsb-bad'}`, role: "status", "data-dsb-login-answer": true, children: answer.message }) : null] }), _jsx("div", { className: css.itemActions, children: _jsx(Btn, { disabled: running, title: t('loginCheckTitle'), onClick: () => void card.checkLogin(profile.id, platform), data: "login-check", children: running ? t('loginChecking') : t('loginCheck') }) })] });
}
function StatusRows({ card }) {
    const { t } = card;
    const state = card.useLoginStatus(snapshot => snapshot);
    const changes = card.useBrowserSettings(snapshot => snapshot.changes);
    const view = state.view;
    const connected = (value) => value === 'yes' ? { tone: 'success', text: t('loginConnectedYes') } : value === 'no' ? { tone: 'warning', text: t('loginConnectedNo') } : { tone: 'outline', text: t('loginConnectedUnknown') };
    return _jsxs(Row, { label: t('loginStatus'), hint: t('loginStatusHint'), labels: rowLabels(t), wide: true, children: [_jsxs("div", { className: css.list, "data-dsb-login-status": true, children: [state.loading && !view ? _jsx("p", { className: css.empty, children: t('loginStatusLoading') }) : null, state.failed && !view ? _jsx("p", { className: css.empty, children: t('loginStatusUnavailable') }) : null, view && view.profiles.length === 0 ? _jsx("p", { className: css.empty, children: t('loginStatusEmpty') }) : null, view?.profiles.map(profile => {
                        const link = connected(profile.connected);
                        return _jsxs("div", { className: css.stack, "data-dsb-login-status-profile": profile.id, children: [_jsxs(SubHead, { children: [profile.label, " ", _jsx("code", { children: profile.id }), " \u00B7 OpenCLI: ", _jsx("code", { children: profile.opencliProfile ?? t('loginOpencliDefault') }), " ", _jsx(Badge, { tone: link.tone, children: link.text }), profile.default ? _jsxs(_Fragment, { children: [" ", _jsx(Badge, { tone: "info", children: t('defaultLoginProfile') })] }) : null] }), profile.platforms.length === 0 ? _jsx("p", { className: css.empty, children: t('loginNoPlatforms') }) : profile.platforms.map(platform => _jsx(PlatformLine, { card: card, profile: profile, platform: platform }, platform))] }, profile.id);
                    })] }), changes.some(field => field === 'loginProfiles' || field === 'defaultLoginProfile') ? _jsx("p", { className: css.rowHint, role: "note", children: t('loginUnsaved') }) : null, _jsx("div", { children: _jsx(Btn, { onClick: card.refreshLoginStatus, data: "login-refresh", children: t('loginRefresh') }) })] });
}
export function LoginGroup({ card }) {
    const { t } = card;
    const count = useOverriddenCount(card, [...LOGIN_FIELDS, 'loginProfiles']);
    return _jsxs(Group, { id: "login", title: t('groupLogin'), summary: t('groupLoginSub'), badges: count ? _jsx(Badge, { tone: "info", children: fill(t('overriddenCount'), { n: count }) }) : null, children: [_jsx(ProfileList, { card: card }), _jsx(DefaultRow, { card: card }), _jsx(StatusRows, { card: card })] });
}
//# sourceMappingURL=group-login.js.map