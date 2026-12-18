import { describe, expect, it } from "vitest";
import { selectCandidate } from "../../src/shadow/candidate.js";
import type { CompareInput } from "../../src/shadow/compare.js";
import type { ApiVerdict } from "../../src/shadow/types.js";

const biz = (domain: string, name: string | null = "Example Ltd"): ApiVerdict => ({ verdict: "business", domain, name });
const base: CompareInput = { ipapi: biz("example.com"), iplocate: { verdict: "none", name: null }, ipnetdb: { verdict: "not_found" }, hostingRangeMatched: false, enrich: { kind: "no_domain" } };
describe("waterfall candidate selection", () => {
  it("accepts a single uncontested claim as medium", () => {
    expect(selectCandidate(base, [])).toEqual({ domain: "example.com", organisationName: "Example Ltd", confidence: "medium" });
  });
  it("accepts related domains as high and deterministically chooses the shorter", () => {
    expect(selectCandidate({ ...base, ipapi: biz("sales.example.com"), iplocate: biz("example.com") }, [])).toMatchObject({ domain: "example.com", confidence: "high" });
  });
  it("never duplicates an Enrich qualification", () => {
    expect(selectCandidate({ ...base, enrich: { kind: "resolved", domain: "example.com", usageType: "COM", status: "qualified" } }, [])).toBeNull();
  });
  it("accepts a candidate when Enrich was not called", () => {
    expect(selectCandidate({ ...base, enrich: { kind: "not_called", reason: "cap_exhausted" } }, [])?.confidence).toBe("medium");
  });
  it("rejects conflicts and hosting ranges", () => {
    expect(selectCandidate({ ...base, iplocate: biz("other.example") }, [])).toBeNull();
    expect(selectCandidate({ ...base, hostingRangeMatched: true }, [])).toBeNull();
    for (const verdict of ["hosting", "anonymous", "mobile"] as const) expect(selectCandidate({ ...base, iplocate: { verdict, name: null } }, [])).toBeNull();
  });
  it("rejects shared email domains, denied domains and their subdomains", () => {
    for (const domain of ["gmail.com", "mail.gmail.com", "denied.example", "sales.denied.example", "192.0.2.1"]) {
      expect(selectCandidate({ ...base, ipapi: biz(domain) }, ["denied.example"])).toBeNull();
    }
  });
  it("rejects network operator names and matching ISP identities", () => {
    expect(selectCandidate({ ...base, ipapi: biz("example.com", "Example Telecom") }, [])).toBeNull();
    expect(selectCandidate({ ...base, iplocate: { verdict: "isp", name: "Example Limited" } }, [])).toBeNull();
    expect(selectCandidate({ ...base, ipapi: biz("example.com", "Example Transit"), ipnetdb: { verdict: "found", prefixEntity: "Example Transit", asEntity: null, asn: 64496 } }, [])).toBeNull();
  });
});
