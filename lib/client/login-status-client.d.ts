import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client';
/** What `loginProfiles` reports (see BrowserService.loginProfiles); the card shows it and never writes it. */
export interface LoginStatusRowView {
    platform: string;
    action: string;
    state: string;
    evidence: 'observed' | 'checked';
    at: string;
    lastOkAt?: string;
    code?: string;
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
}
export interface LoginProfilesViewState {
    defaultProfile?: string;
    profiles: LoginProfileViewRow[];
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
export interface LoginStatusState {
    loading: boolean;
    /** The plugin did not answer (or answered with another shape): the card then shows no status. */
    failed: boolean;
    view?: LoginProfilesViewState;
    /** Checks in flight, by `profile|platform`. */
    checking: Record<string, boolean>;
    /** The last answer of each check, by `profile|platform`. */
    answers: Record<string, LoginCheckAnswer>;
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
    };
    snapshot(): LoginStatusState;
    dispose(): void;
    refresh(): Promise<void>;
    check(profile: string, platform: string): Promise<void>;
    private publish;
}
