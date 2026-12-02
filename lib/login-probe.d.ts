/**
 * Reading what OpenCLI answers to the login-related command the plugin runs:
 *
 * - `opencli [--profile X] auth status --site <site> -f json --timeout <s>`: the quick check before a search. Quick mode
 *   does not navigate: it reads the site's key cookies, so a "logged in" only means the cookies are there.
 *
 * Only the status fields are read. Whatever else the answers carry (an identity, a name, an id) is read past and
 * dropped: nothing of it reaches a return value, a status row or a log line.
 * @module dsh-browser/login-probe
 */
import type { CliResult } from './deps.ts';
export type ProbeResult = 'not_logged_in' | 'cookie_present' | 'unknown' | 'unsupported' | 'not_connected' | 'error';
export interface ProbeVerdict {
    result: ProbeResult;
    /** A short machine code, for `error` (and the OpenCLI code behind `not_connected`). */
    code?: string;
    /** OpenCLI's own error message (never an answer row), for `not_connected` and `error`. */
    message?: string;
}
/** The rows of an answer: a bare object, an array (1.8), or `{ ok: true, data }` around either (2.x). undefined = not JSON of that shape. */
export declare function answerRows(stdout: string): Record<string, unknown>[] | undefined;
/** Classify one finished `auth status --site <site>` run. */
export declare function interpretAuthStatus(run: CliResult, site: string): ProbeVerdict;
