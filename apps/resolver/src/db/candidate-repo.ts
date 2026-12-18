/** Unconfirmed candidate writes: never update confirmed activity or cache. */
import { canonicaliseDomain, canonicaliseOrganisationName } from "../resolution/qualify.js";
import type { ObservationScope, ObservationContext } from "../contracts/db.js";
import type { WaterfallCandidate } from "../shadow/candidate.js";
import type { Logger } from "../log/index.js";
import { validContext } from "./activity-repo.js";
import { DbError, guarded, type Pool } from "./pool.js";

export interface RecordCandidateInput {
  scope: ObservationScope;
  observationRef: string;
  observedAt: Date;
  candidate: WaterfallCandidate;
  context?: ObservationContext;
}

export interface CandidateRepository {
  recordCandidate(input: RecordCandidateInput): Promise<"recorded" | "duplicate" | "confirmed">;
}

// Insert a registry identity only when absent. Never overwrite an existing
// organisation name or touch the confirmed last-seen timestamp.
const INSERT_COMPANY = `
INSERT INTO companies (domain, organisation_name, first_seen_at, last_seen_at)
VALUES ($1::text, $2::text, $3::timestamptz, $3::timestamptz)
ON CONFLICT (domain) DO NOTHING`;
const LOCK_COMPANY = `SELECT id FROM companies WHERE domain = $1::text FOR UPDATE`;
const CONFIRMED_REF = `
SELECT 1 FROM company_observation_refs
WHERE installation_id = $1::text AND website_id = $2::text AND observation_ref = $3::text`;
const INSERT_REF = `
INSERT INTO waterfall_candidate_refs (installation_id, website_id, observation_ref, company_id, observed_at)
VALUES ($1::text, $2::text, $3::text, $4::bigint, $5::timestamptz)
ON CONFLICT (installation_id, website_id, observation_ref) DO NOTHING
RETURNING 1`;
const INSERT_OBSERVATION = `
INSERT INTO company_observations (installation_id, website_id, observation_ref, company_id, observed_at, source, confidence,
                                  page_key, acquisition, entrance_contract, eligibility)
VALUES ($1::text, $2::text, $3::text, $4::bigint, $5::timestamptz, 'waterfall', $6::text,
        $7::text, $8::text, $9::text, $10::text)`;

export function createCandidateRepository(pool: Pool, logger?: Logger): CandidateRepository {
  return {
    async recordCandidate(input) {
      const domain = canonicaliseDomain(input.candidate.domain);
      const name = canonicaliseOrganisationName(input.candidate.organisationName);
      if (!domain || domain !== input.candidate.domain) throw new DbError("INVALID_DOMAIN");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.observationRef)) throw new DbError("INVALID_REF");
      if (input.candidate.confidence !== "high" && input.candidate.confidence !== "medium") throw new DbError("INVALID_CONFIDENCE");
      if (!(input.observedAt instanceof Date) || !Number.isFinite(input.observedAt.getTime())) throw new DbError("INVALID_DATE");
      if (input.context !== undefined && !validContext(input.context)) throw new DbError("INVALID_CONTEXT");
      const ref = [input.scope.installationId, input.scope.websiteId, input.observationRef];
      return guarded(logger, async () => {
        const client = await pool.connect();
        let failed = false;
        try {
          await client.query("BEGIN");
          try {
            if ((await client.query(CONFIRMED_REF, ref)).rowCount) {
              await client.query("ROLLBACK");
              return "confirmed";
            }
            await client.query(INSERT_COMPANY, [domain, name, input.observedAt]);
            const company = (await client.query<{ id: string }>(LOCK_COMPANY, [domain])).rows[0];
            if (!company) throw new DbError("NO_COMPANY");
            // Recheck after locking, in case a confirmed write just completed.
            if ((await client.query(CONFIRMED_REF, ref)).rowCount) {
              await client.query("ROLLBACK");
              return "confirmed";
            }
            const args = [...ref, company.id, input.observedAt];
            const inserted = await client.query(INSERT_REF, args);
            if (!inserted.rowCount) {
              // Roll back a speculative registry insert on a duplicate, too.
              await client.query("ROLLBACK");
              return "duplicate";
            }
            const ctx = input.context;
            await client.query(INSERT_OBSERVATION, [...args, input.candidate.confidence,
              ctx?.pageKey ?? null, ctx?.acquisition ?? null, ctx?.entranceContract ?? null, ctx?.eligibility ?? null]);
            await client.query("COMMIT");
            return "recorded";
          } catch (err) {
            failed = true;
            await client.query("ROLLBACK").catch(() => undefined);
            throw err;
          }
        } finally {
          client.release(failed);
        }
      });
    },
  };
}
