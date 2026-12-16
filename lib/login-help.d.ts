/**
 * Login help: where a person goes to log in to (or register on) a platform, whether the settings card can open the
 * login page for them through OpenCLI, and which platforms they asked not to be reminded about. Pure rules and
 * constants, no I/O: reading `loginPages` and `loginSuggestions`, and building the answer of `loginHelp`.
 *
 * Nothing here visits a site, and nothing here stores a credential: the addresses are public pages.
 * @module dsh-browser/login-help
 */
export interface LoginPages {
    loginUrl?: string;
    registerUrl?: string;
}
/**
 * The built-in addresses. They are the commonly used ones and were NOT opened and checked one by one: a site moves its
 * login page now and then, and `loginPages` overrides each address per platform.
 */
export declare const BUILTIN_LOGIN_PAGES: Readonly<Record<string, Required<Pick<LoginPages, 'loginUrl'>> & Pick<LoginPages, 'registerUrl'>>>;
export interface ResolvedLoginHelpConfig {
    /** Per platform: the addresses the user set (a field left out falls back to the built-in one). */
    pages: Record<string, LoginPages>;
    /** Platforms the user does not want login suggestions for. */
    muted: string[];
    warnings: string[];
}
/**
 * Read `loginPages` and `loginSuggestions`. Never throws: an entry that is refused is dropped (or, for one bad
 * address, that address alone) and reported in `warnings`.
 */
export declare function resolveLoginHelpConfig(rawPages: unknown, rawSuggestions: unknown): ResolvedLoginHelpConfig;
/** What `loginHelp` answers. */
export interface LoginHelp {
    platform: string;
    /** The login profile to log in in: the one asked about, else the first the platform's plan would try. */
    profile?: {
        id: string;
        label: string;
    };
    loginUrl?: string;
    registerUrl?: string;
    /** The settings card can open the login page itself (OpenCLI is on and there is a login address to open). */
    canOpenLogin: boolean;
    /** The user asked not to be reminded to log in to this platform. */
    muted: boolean;
    /** Asked about a login file (`profile: 'auth:<id>'`): there is no button, the login is saved to the file with `saveLoginCommand`. */
    auth?: true;
    /** Login files only: the command that saves the login file (Web Search Pro's `scripts/save-login.mjs`); present when the caller gave the login page and domains and the file has a path. */
    saveLoginCommand?: string;
}
/** `node scripts/save-login.mjs --url <loginUrl> --domains <d1,d2> <storageStatePath>`; the script path is relative (the caller makes it absolute). */
export declare function saveLoginCommand(input: {
    loginUrl: string;
    domains: readonly string[];
    storageStatePath: string;
}): string;
export declare function buildLoginHelp(input: {
    platform: string;
    profile?: {
        id: string;
        label: string;
    };
    config: ResolvedLoginHelpConfig;
    opencliOn: boolean;
}): LoginHelp;
