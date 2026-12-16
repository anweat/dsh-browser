import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client';
/** What `loginProfiles` reports (see BrowserService.loginProfiles); the card shows it and never writes it. */
export interface LoginStatusRowView {
    platform: string;
    action: string;
    state: string;
    evidence: 'observed' | 'checked' | 'probed';
    at: string;
    lastOkAt?: string;
    probedAt?: string;
    code?: string;
}
/** Where to log in for one platform and whether the card can open the login page itself. */
export interface LoginHelpView {
    loginUrl?: string;
    registerUrl?: string;
    canOpenLogin: boolean;
    muted: boolean;
}
export interface LoginProfileViewRow {
    id: string;
    label: string;
    opencliProfile?: string;
    platforms: string[];
    strategyPlatforms?: string[];
    default: boolean;
    connected: 'yes' | 'no' | 'unknown';
    contextId?: string;
    status: LoginStatusRowView[];
    /** By platform; an older plugin sends none. */
    help?: Record<string, LoginHelpView>;
}
/**
 * The answer of the "open login page" button: a message (Chinese, from the plugin) and, when the page could not be opened, the address to open by hand.
 * `opened` means the page was opened for a site with no quick check: the window stays and the person presses "check" after logging in.
 */
export interface LoginOpenAnswer {
    ok: boolean;
    result?: 'login_complete' | 'needs_login' | 'opened' | 'timeout' | 'not_connected' | 'unsupported' | 'busy' | 'refused' | 'error' | (string & {});
    message: string;
    loginUrl?: string;
}
/** Platforms used with one login file (AuthProfile), with what searches and reads last saw. An older plugin sends none. */
export interface AuthLoginViewRow {
    id: string;
    platforms: string[];
    status: LoginStatusRowView[];
}
export interface LoginProfilesViewState {
    defaultProfile?: string;
    profiles: LoginProfileViewRow[];
    authLogins?: AuthLoginViewRow[];
}
/** The answer of a check: `ok` and a message are always there; `state` only when the check settled it. */
export interface LoginCheckAnswer {
    ok: boolean;
    state?: 'ready' | 'needs_login';
    result?: string;
    message: string;
}
/** Only a reply of the right shape is used: an older plugin, or a bridge that answers `{}` to every endpoint, must not break the card. */
export declare function isLoginView(value: unknown): value is LoginProfilesViewState;
export declare function isCheckAnswer(value: unknown): value is LoginCheckAnswer;
export declare function isOpenAnswer(value: unknown): value is LoginOpenAnswer;
export interface LoginStatusState {
    loading: boolean;
    /** The plugin did not answer (or answered with another shape): the card then shows no status. */
    failed: boolean;
    view?: LoginProfilesViewState;
    /** Checks in flight, by `profile|platform`. */
    checking: Record<string, boolean>;
    /** The last answer of each check, by `profile|platform`. */
    answers: Record<string, LoginCheckAnswer>;
    /** Login pages being waited for, by `profile|platform`. */
    opening: Record<string, boolean>;
    /** The last answer of each "open login page", by `profile|platform`. */
    openAnswers: Record<string, LoginOpenAnswer>;
}
export declare const checkKey: (profile: string, platform: string) => string;
/** Reads the login profiles' status and runs the user's checks. A check only ever runs because a button was pressed. */
export declare class LoginStatusController {
    private readonly rpc;
    private readonly store;
    private disposed;
    constructor(rpc: ClientConnectionRpc);
    inject(): {
        hooks: {
            loginStatus: SnapshotStore<LoginStatusState>;
        };
        refreshLoginStatus: () => void;
        checkLogin: (profile: string, platform: string) => Promise<void>;
        openLogin: (profile: string, platform: string) => Promise<void>;
    };
    snapshot(): LoginStatusState;
    dispose(): void;
    refresh(): Promise<void>;
    check(profile: string, platform: string): Promise<void>;
    /** The "open login page" button. The call lasts until the person has logged in, five minutes, or (a site with no quick check) a few seconds until `opened`; only one runs per profile. */
    open(profile: string, platform: string): Promise<void>;
    private publish;
}
