/** Candidate selection is deliberately separate from confirmed qualification. */
import { canonicaliseDomain, canonicaliseOrganisationName, isNetworkOperatorName, sameOrganisation } from "../resolution/qualify.js";
import { compare, sameDomain } from "./compare.js";
import type { CompareInput } from "./compare.js";

export interface WaterfallCandidate {
  domain: string;
  organisationName: string | null;
  confidence: "high" | "medium";
}

const SHARED_DOMAINS = ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.uk", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com"];

/** Never promote an Enrich qualification, conflicting claim or network owner. */
export function selectCandidate(input: CompareInput, deniedDomains: readonly string[]): WaterfallCandidate | null {
  const result = compare(input);
  if (result.enrich === "resolved_business" || (result.waterfall !== "high" && result.waterfall !== "medium")) return null;
  const claims = [input.ipapi, input.iplocate].filter((v) => v.verdict === "business");
  const blocked = [...SHARED_DOMAINS, ...deniedDomains].map(canonicaliseDomain).filter((d): d is string => d !== null);
  const networkNames = [input.ipapi, input.iplocate].flatMap((v) => v.verdict === "isp" && v.name ? [v.name] : []);
  if (input.ipnetdb.verdict === "found") {
    for (const n of [input.ipnetdb.prefixEntity, input.ipnetdb.asEntity]) if (n && isNetworkOperatorName(n)) networkNames.push(n);
  }
  const canonical = claims.map((v) => ({ domain: canonicaliseDomain(v.domain), name: canonicaliseOrganisationName(v.name) }));
  // Reject the entire candidate when any contributing claim is unsafe.
  if (canonical.some(({ domain, name }) => domain === null || blocked.some((d) => sameDomain(domain, d)) || (name !== null && (isNetworkOperatorName(name) || networkNames.some((n) => sameOrganisation(n, name)))))) return null;
  const sorted = canonical.sort((a, b) => (a.domain?.length ?? 0) - (b.domain?.length ?? 0) || (a.domain ?? "").localeCompare(b.domain ?? ""));
  const first = sorted[0];
  if (!first?.domain) return null;
  return { domain: first.domain, organisationName: first.name ?? sorted.find((v) => v.name !== null)?.name ?? null, confidence: result.waterfall };
}
