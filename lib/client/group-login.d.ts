/**
 * "OpenCLI login profiles": which Chrome profile (as OpenCLI knows it) each platform search runs in, which one is the
 * default, and what the plugin has seen of each profile's logins. Not the storageState profiles of the access group.
 *
 * The profile list is a list with a dialog, staged like every other control; the status list below it reads the
 * plugin's answer (`loginProfiles`) and offers a per-platform "Check" that runs only when pressed.
 * @module dsh-browser/client/group-login
 */
import { type Card } from './field-rows.tsx';
export declare const LOGIN_FIELDS: readonly ["defaultLoginProfile", "loginStrategies", "loginScope", "siteRates", "warmTabs", "loginPages", "loginSuggestions"];
export declare function LoginGroup({ card }: {
    card: Card;
}): import("react").JSX.Element;
