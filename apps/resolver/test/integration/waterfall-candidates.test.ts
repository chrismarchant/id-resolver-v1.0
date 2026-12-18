import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCandidateRepository } from "../../src/db/candidate-repo.js";
import { createActivityRepository } from "../../src/db/activity-repo.js";
import { createReportingRepository } from "../../src/db/reporting-repo.js";
import { createFeedRetention } from "../../src/db/retention.js";
import { eraseCompany } from "../../src/db/erasure.js";
import { applyMigrations } from "../../src/db/migrate.js";
import { createPool, type Pool } from "../../src/db/pool.js";
import { createScratchDatabase } from "../helpers/db.js";

describe("waterfall candidate persistence and isolation", () => {
  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>;
  let pool: Pool;
  const scope = { installationId: "inst-candidates", websiteId: "site-candidates" };
  const at = new Date("2026-12-01T12:00:00Z");
  beforeAll(async () => {
    scratch = await createScratchDatabase();
    pool = createPool({ databaseUrl: scratch.url, ssl: "disable", max: 5 });
    await applyMigrations(pool);
  });
  afterAll(async () => {
    await pool?.end();
    await scratch?.drop();
  });
  it("deduplicates concurrently, preserves confirmed statistics and applies retention and erasure", async () => {
    const candidates = createCandidateRepository(pool);
    const activity = createActivityRepository(pool);
    const reporting = createReportingRepository(pool);
    const input = { scope, observationRef: "candidate-test-ref", observedAt: at, candidate: { domain: "candidate.example", organisationName: "Candidate Ltd", confidence: "high" as const } };
    const results = await Promise.all([candidates.recordCandidate(input), candidates.recordCandidate(input)]);
    expect(results.sort()).toEqual(["duplicate", "recorded"]);
    const range = { from: new Date("2026-11-30"), to: new Date("2026-12-03") };
    expect((await reporting.summary(scope, range)).observations).toBe(0);
    expect((await reporting.listCompanies(scope, { order: "id", limit: 10, cursor: null })).items).toHaveLength(0);
    const first = await reporting.feed(scope, { after: null, limit: 10 });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({ type: "observation", method: "waterfall", confidence: "high" });
    const id = Number((await pool.query<{id:string}>("SELECT id FROM companies WHERE domain = $1", [input.candidate.domain])).rows[0]!.id);
    const confirmed = { scope, companyId: id, observationRef: input.observationRef, source: "provider" as const, observedAt: new Date("2026-12-02T12:00:00Z") };
    expect(await activity.recordObservation(confirmed)).toMatchObject({ kind: "recorded", previouslySeen: false });
    expect(await activity.recordObservation(confirmed)).toMatchObject({ kind: "duplicate", sameCompany: true });
    expect(await candidates.recordCandidate(input)).toBe("confirmed");
    expect(await reporting.summary(scope, range)).toMatchObject({ observations: 1, observedCompanies: 1, newlyObservedCompanies: 1 });
    expect((await reporting.listObservations(scope, id, { limit: 10, cursor: null })).items).toHaveLength(1);
    const all = await reporting.feed(scope, { after: null, limit: 10 });
    expect(all.items.map(x => x.type === "observation" ? x.method : x.type)).toEqual(["waterfall","provider"]);
    expect(await createFeedRetention(pool).pruneBefore(new Date("2026-12-02"), 10)).toBe(1);
    expect(await reporting.feedWatermark(scope)).not.toBeNull();
    expect((await pool.query("SELECT 1 FROM waterfall_candidate_refs WHERE company_id = $1", [id])).rowCount).toBe(1);
    expect(await eraseCompany(pool, { companyId: id })).toMatchObject({ erased: true, tombstones: 1 });
    expect((await pool.query("SELECT 1 FROM waterfall_candidate_refs WHERE company_id = $1", [id])).rowCount).toBe(0);
  });
});
