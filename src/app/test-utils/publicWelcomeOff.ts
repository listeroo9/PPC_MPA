import { chromium } from "playwright";

import { PUBLIC_WELCOME_STORAGE_KEY } from "../lib/publicWelcome.ts";

/**
 * Test aid: importing this module (for its side effect) marks the public Landing welcome as already seen in every browser context the suite
 * creates, exactly as if the visitor had already had it in that tab. Suites about anything other than the welcome itself import it so the
 * start-up layer (which makes the Landing inert for about 1.3s) never sits between them and the page. PublicWelcome.browser.test.ts does NOT
 * import it, so it exercises the real behaviour. Production code has no switch for this.
 */
const SEED = (key: string) => { try { if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, "1"); } catch { /* ignore */ } };

const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args: Parameters<typeof launch>) => {
  const browser = await launch(...args);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...contextArgs: Parameters<typeof newContext>) => {
    const context = await newContext(...contextArgs);
    await context.addInitScript(SEED, PUBLIC_WELCOME_STORAGE_KEY);
    return context;
  };
  return browser;
};
