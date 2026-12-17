/** Counterfactual exclusion decision shared by measurement and enforcement.
 * IPNetDB and Enrich are deliberately not inputs.
 */
import type { ApiVerdict } from "./types.js";

export type PrefilterVetoRule = "any" | "both";

export function prefilterEligible(
  ipapi: ApiVerdict,
  iplocate: ApiVerdict,
  hostingRangeMatched: boolean,
  rule: PrefilterVetoRule,
): boolean {
  const verdicts = [ipapi.verdict, iplocate.verdict];
  // Fail open on any enabled API failure; a disabled source cannot vote.
  if (verdicts.some((v) => v === "error" || v === "timeout" || v === "quota" || v === "auth")) return false;
  if (verdicts.some((v) => v === "business" || v === "business_no_domain")) return false;
  if (verdicts.every((v) => v === "disabled")) return false;
  const vetoes = verdicts.filter((v) => v === "hosting" || v === "anonymous" || v === "mobile").length;
  return rule === "both"
    ? vetoes === 2 || (vetoes === 1 && hostingRangeMatched)
    : vetoes > 0 || hostingRangeMatched;
}
