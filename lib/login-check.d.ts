/**
 * Reading the answer of `opencli [--profile X] <site> whoami -f json` for the settings card's "check" button.
 *
 * Only whether the profile is logged in is taken from the answer. Whatever else whoami prints (names, ids, avatars)
 * is read past and discarded; nothing of it reaches a return value, a row or a log line.
 * @module dsh-browser/login-check
 */
export type WhoamiKind = 'logged_in' | 'logged_out' | 'needs_login' | 'not_connected' | 'unsupported' | 'error';
export interface WhoamiVerdict {
    kind: WhoamiKind;
    /** A short machine code for `error` (and the OpenCLI code behind the others, when there is one). */
    code?: string;
    /** OpenCLI's own error message (not the whoami answer), for `not_connected` and `error`. */
    message?: string;
}
interface Run {
    code: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
}
/** `logged_in` of a whoami answer: 1.8 prints a bare object or an array of one row, 2.x wraps it as `{ok:true,data}`. undefined = no such field. */
export declare function loggedInOf(stdout: string): boolean | undefined;
/** 1.8 prints a failure as YAML on stderr (`error:\n  code: X\n  message: Y`); this reads those two fields, tolerantly. */
export declare function yamlFailure(text: string): {
    code?: string;
    message?: string;
};
export declare const SAFE_CODE: RegExp;
/** Classify one finished `whoami` run. */
export declare function interpretWhoami(run: Run): WhoamiVerdict;
export {};
