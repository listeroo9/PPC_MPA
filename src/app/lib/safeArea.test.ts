import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Device safe areas. Insets are 0 unless the page opts in with `viewport-fit=cover`, so today's browsers are
 * unchanged; the Researcher shell is ready for a notch / home indicator if the app ever opts in or runs standalone.
 */

const THEME = readFileSync(new URL("../../styles/theme.css", import.meta.url), "utf8");
const INDEX_HTML = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
const SHELL = readFileSync(new URL("../components/ResearcherPortalShell.tsx", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");

test("safe-area tokens map the four env() insets with a 0px fallback", () => {
  for (const side of ["top", "right", "bottom", "left"]) {
    assert.ok(THEME.includes(`--safe-${side}: env(safe-area-inset-${side}, 0px);`), `--safe-${side}`);
  }
});

test("the viewport meta never disables zoom (200% / 400% reflow stays possible)", () => {
  const meta = /<meta[^>]*name="viewport"[^>]*>/.exec(INDEX_HTML)?.[0] ?? "";
  assert.ok(meta.includes("width=device-width"), "responsive viewport");
  assert.equal(/user-scalable\s*=\s*(no|0)|maximum-scale/i.test(meta), false, "zoom is not restricted");
});

test("the Researcher shell uses dynamic viewport height, never 100vh, and applies safe areas at the outer surfaces", () => {
  assert.equal(/min-h-screen|h-screen|100vh/.test(SHELL), false, "no 100vh-based sizing (phone toolbars)");
  assert.ok(SHELL.includes("min-h-dvh"), "min-h-dvh");
  assert.ok(/<header[^>]*pt-\[var\(--safe-top\)\]/.test(SHELL), "header clears the top inset");
  assert.ok(/<footer[^>]*pb-\[var\(--safe-bottom\)\]/.test(SHELL), "footer clears the home indicator");
  assert.ok(SHELL.includes("pl-[var(--safe-left)]") && SHELL.includes("pr-[var(--safe-right)]"), "side insets");
  assert.ok(/focus:top-\[max\(1rem,var\(--safe-top\)\)\]/.test(SHELL), "the fixed skip link stays inside the safe area");
});
