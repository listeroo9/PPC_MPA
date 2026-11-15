import type { Page } from "playwright";

/**
 * Wait until a Radix overlay (Dialog / Sheet / AlertDialog) is ARMED: it is in the DOM and its dismissable layer has been registered in the
 * layer stack. Radix registers the layer in an effect and only then re-renders the layer with its real stack index; until that re-render the
 * content carries `pointer-events: none` and an Escape key press is ignored (the layer does not yet know it is the highest one). On a page that
 * is still busy (a lazy route, a map) that window can last a few hundred milliseconds. "pointer-events is no longer none" is the observable
 * form of "armed", so a keyboard test waits for it instead of sleeping or retrying.
 */
export async function waitForOverlayArmed(page: Page, selector = "[role='dialog'], [role='alertdialog']"): Promise<void> {
  await page.waitForFunction((css) => {
    const layer = document.querySelector(css);
    return !!layer && getComputedStyle(layer).pointerEvents !== "none";
  }, selector);
}
