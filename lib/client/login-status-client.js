import { localStore } from "./automation-assets-client.js";
/** Only a reply of the right shape is used: an older plugin, or a bridge that answers `{}` to every endpoint, must not break the card. */
export function isLoginView(value) {
    const view = value;
    return typeof view === 'object' && view !== null && Array.isArray(view.profiles) && view.profiles.every(profile => profile && typeof profile.id === 'string' && Array.isArray(profile.platforms) && Array.isArray(profile.status)
        && (profile.connected === 'yes' || profile.connected === 'no' || profile.connected === 'unknown'));
}
export function isCheckAnswer(value) {
    const answer = value;
    return typeof answer === 'object' && answer !== null && typeof answer.ok === 'boolean' && typeof answer.message === 'string';
}
export function isOpenAnswer(value) {
    const answer = value;
    return typeof answer === 'object' && answer !== null && typeof answer.ok === 'boolean' && typeof answer.message === 'string';
}
const CHANNEL = '/dsh-browser-assets';
export const checkKey = (profile, platform) => `${profile}|${platform}`;
/** Reads the login profiles' status and runs the user's checks. A check only ever runs because a button was pressed. */
export class LoginStatusController {
    rpc;
    store = localStore({ loading: true, failed: false, checking: {}, answers: {}, opening: {}, openAnswers: {} });
    disposed = false;
    constructor(rpc) {
        this.rpc = rpc;
        void this.refresh();
    }
    inject() {
        return {
            hooks: { loginStatus: this.store },
            refreshLoginStatus: () => { void this.refresh(); },
            checkLogin: (profile, platform) => this.check(profile, platform),
            openLogin: (profile, platform) => this.open(profile, platform),
        };
    }
    snapshot() { return this.store.getSnapshot(); }
    dispose() { this.disposed = true; }
    async refresh() {
        this.publish({ ...this.store.getSnapshot(), loading: true });
        try {
            const result = await this.rpc.call(CHANNEL, 'loginProfiles', {});
            if (!result.ok || !isLoginView(result.value))
                throw new Error('no login view');
            this.publish({ ...this.store.getSnapshot(), loading: false, failed: false, view: result.value });
        }
        catch {
            this.publish({ ...this.store.getSnapshot(), loading: false, failed: true });
        }
    }
    async check(profile, platform) {
        const key = checkKey(profile, platform);
        if (this.store.getSnapshot().checking[key])
            return;
        this.publish({ ...this.store.getSnapshot(), checking: { ...this.store.getSnapshot().checking, [key]: true } });
        let answer;
        try {
            const result = await this.rpc.call(CHANNEL, 'loginCheck', { profile, platform });
            answer = result.ok ? (isCheckAnswer(result.value) ? result.value : { ok: false, message: 'unexpected answer' }) : { ok: false, message: result.error.message };
        }
        catch (error) {
            answer = { ok: false, message: String(error instanceof Error ? error.message : error).slice(0, 200) };
        }
        const { [key]: _done, ...rest } = this.store.getSnapshot().checking;
        this.publish({ ...this.store.getSnapshot(), checking: rest, answers: { ...this.store.getSnapshot().answers, [key]: answer } });
        await this.refresh();
    }
    /** The "open login page" button. The call lasts until the person has logged in, five minutes, or (a site with no quick check) a few seconds until `opened`; only one runs per profile. */
    async open(profile, platform) {
        const key = checkKey(profile, platform);
        const busyProfile = Object.keys(this.store.getSnapshot().opening).some(other => other.startsWith(`${profile}|`));
        if (busyProfile)
            return;
        this.publish({ ...this.store.getSnapshot(), opening: { ...this.store.getSnapshot().opening, [key]: true } });
        let answer;
        try {
            const result = await this.rpc.call(CHANNEL, 'loginOpen', { profile, platform });
            answer = result.ok ? (isOpenAnswer(result.value) ? result.value : { ok: false, message: 'unexpected answer' }) : { ok: false, message: result.error.message };
        }
        catch (error) {
            answer = { ok: false, message: String(error instanceof Error ? error.message : error).slice(0, 200) };
        }
        const { [key]: _done, ...rest } = this.store.getSnapshot().opening;
        this.publish({ ...this.store.getSnapshot(), opening: rest, openAnswers: { ...this.store.getSnapshot().openAnswers, [key]: answer } });
        await this.refresh();
    }
    publish(state) { if (!this.disposed)
        this.store.set(state); }
}
//# sourceMappingURL=login-status-client.js.map