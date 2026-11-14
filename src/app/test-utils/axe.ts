import AxeBuilder from "@axe-core/playwright";
import type { Page } from "playwright";

/**
 * Minimal accessibility guardrail (UI-0). Runs axe-core on the current page for WCAG 2.0/2.1/2.2 A + AA rules and
 * reports serious/critical findings. Used as a RATCHET: a route may keep the findings recorded in a baseline file, but a
 * rule that is not in the baseline fails the test, and fixed rules should be removed from the baseline.
 */

export interface AxeFinding {
  id: string;
  impact: "serious" | "critical";
  help: string;
  nodes: number;
}

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

export async function scanAccessibility(page: Page, options: { include?: string; exclude?: string[]; disableRules?: string[] } = {}): Promise<AxeFinding[]> {
  // A page that is still opening (or an alert that is still entering) is partly transparent and axe would measure that blend, not the
  // final colours. Wait for the observable state (every running animation has finished), never for an arbitrary time.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  // A below-the-fold section that has not been scrolled to yet is still pending (transparent): show every revealable section so axe checks the real colours.
  await page.evaluate(() => document.documentElement.setAttribute("data-reveal-all", ""));
  let builder = new AxeBuilder({ page }).withTags(TAGS);
  if (options.include) builder = builder.include(options.include);
  for (const selector of options.exclude ?? []) builder = builder.exclude(selector);
  if (options.disableRules?.length) builder = builder.disableRules(options.disableRules);
  const { violations } = await builder.analyze();
  await page.evaluate(() => document.documentElement.removeAttribute("data-reveal-all"));
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({ id: violation.id, impact: violation.impact as AxeFinding["impact"], help: violation.help, nodes: violation.nodes.length }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Rule ids found now that are not allowed by the baseline (the regressions). */
export function newFindings(found: AxeFinding[], baselineRuleIds: string[]): AxeFinding[] {
  return found.filter((finding) => !baselineRuleIds.includes(finding.id));
}

/** Baseline rule ids that no longer occur (candidates to delete from the baseline: the ratchet only tightens). */
export function fixedFindings(found: AxeFinding[], baselineRuleIds: string[]): string[] {
  return baselineRuleIds.filter((id) => !found.some((finding) => finding.id === id));
}
