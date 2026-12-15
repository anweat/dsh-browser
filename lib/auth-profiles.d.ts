export interface AuthProfileConfig {
    storageStatePath: string;
    allowedDomains: string[];
    /** Merge changed cookies/localStorage back into the file when a context closes (see auth-state.ts). Defaults to false. */
    persistState?: boolean;
}
export interface ResolvedAuthProfile extends AuthProfileConfig {
    id: string;
    persistState: boolean;
}
export declare function hostAllowed(hostname: string, domains: readonly string[]): boolean;
export declare class AuthProfileStore {
    private profiles;
    constructor(profiles?: Record<string, AuthProfileConfig>);
    /** Swap in the effective profiles (baseline plus policy overlay); sessions resolve against them from the next call on. */
    replace(profiles: Record<string, AuthProfileConfig>): void;
    get(id: string): AuthProfileConfig | undefined;
    /** The profile for a URL of its domains; without a URL (a page opened blank) only the profile itself is checked. Errors do not name the state file's path. */
    resolve(id: string, targetUrl?: string): ResolvedAuthProfile;
    list(): {
        id: string;
        allowedDomains: string[];
        persistState: boolean;
    }[];
}
