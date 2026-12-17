import { describe, expect, it } from "vitest";
import { prefilterEligible } from "../../src/shadow/prefilter.js";
import type { ApiVerdict } from "../../src/shadow/types.js";

const hosting: ApiVerdict = { verdict: "hosting", name: null };
const mobile: ApiVerdict = { verdict: "mobile", name: null };
const isp: ApiVerdict = { verdict: "isp", name: null };
const disabled: ApiVerdict = { verdict: "disabled" };

describe("prefilterEligible", () => {
  it("any accepts one veto, both requires corroboration", () => {
    expect(prefilterEligible(hosting, isp, false, "any")).toBe(true);
    expect(prefilterEligible(hosting, isp, false, "both")).toBe(false);
    expect(prefilterEligible(hosting, mobile, false, "both")).toBe(true);
    expect(prefilterEligible(hosting, isp, true, "both")).toBe(true);
    expect(prefilterEligible(isp, isp, true, "both")).toBe(false);
    expect(prefilterEligible(isp, isp, true, "any")).toBe(true);
  });

  it("business claims always win, including claims without domains", () => {
    const claims: ApiVerdict[] = [
      { verdict: "business", domain: "example.com", name: null },
      { verdict: "business_no_domain", name: null },
    ];
    for (const claim of claims) {
      for (const rule of ["any", "both"] as const) {
        expect(prefilterEligible(hosting, claim, true, rule)).toBe(false);
        expect(prefilterEligible(claim, hosting, true, rule)).toBe(false);
      }
    }
  });

  it.each(["error", "timeout", "quota", "auth"] as const)("fails open on %s", (verdict) => {
    for (const rule of ["any", "both"] as const) {
      expect(prefilterEligible(hosting, { verdict }, true, rule)).toBe(false);
      expect(prefilterEligible({ verdict }, hosting, true, rule)).toBe(false);
    }
  });

  it("disabled sources never vote and ISP alone is not a veto", () => {
    expect(prefilterEligible(disabled, disabled, true, "any")).toBe(false);
    expect(prefilterEligible(disabled, disabled, true, "both")).toBe(false);
    expect(prefilterEligible(hosting, disabled, false, "any")).toBe(true);
    expect(prefilterEligible(hosting, disabled, false, "both")).toBe(false);
    expect(prefilterEligible(isp, isp, false, "any")).toBe(false);
  });
});
