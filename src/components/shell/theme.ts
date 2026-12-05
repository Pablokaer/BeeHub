// Relative import: tests/e2e (Playwright) imports this file directly.
import { LANG_SCRIPT } from "../../lib/i18n/locales";

/** Day/night preference, stored per browser. "light" is the default when nothing is saved. */
export const THEME_STORAGE_KEY = "ch-theme";
export type Theme = "light" | "dark";

/**
 * Runs in <head> before first paint; must stay tiny and dependency-free. Applies the saved theme, then
 * the interface language to <html lang> (LANG_SCRIPT, src/lib/i18n/locales.ts). One constant script, so
 * the CSP allows it by a single hash (src/lib/csp.ts).
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}${LANG_SCRIPT}})()`;
