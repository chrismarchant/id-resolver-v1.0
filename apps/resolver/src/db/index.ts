import type {
  ActivityRepository,
  CacheRepository,
  CompanyRepository,
  ControlsRepository,
  ReportingRepository,
  ShadowRepository,
  UsageRepository,
} from "../contracts/db.js";
import type { BotVisitRepository } from "../contracts/bot-visit.js";
import type { EventRepository } from "../contracts/event.js";
import type { Logger } from "../log/index.js";
import { createCandidateRepository, type CandidateRepository } from "./candidate-repo.js";
import { createActivityRepository } from "./activity-repo.js";
import { createBotVisitRepository } from "./bot-visit-repo.js";
import { createCacheRepository } from "./cache-repo.js";
import { createCompanyRepository } from "./company-repo.js";
import { createControlsRepository } from "./controls-repo.js";
import { createEventRepository } from "./event-repo.js";
import { createPool, type DbCredentials, type DbTlsInput, type Pool } from "./pool.js";
import { createReportingRepository } from "./reporting-repo.js";
import { createShadowRepository } from "./shadow-repo.js";
import { createUsageRepository } from "./usage-repo.js";

const PING_TIMEOUT_MS = 1_000;

export interface Db {
  pool: Pool;
  cache: CacheRepository;
  usage: UsageRepository;
  controls: ControlsRepository;
  companies: CompanyRepository;
  activity: ActivityRepository;
  candidates: CandidateRepository;
  reporting: ReportingRepository;
  /** Browser events (event.v1): statements on browser_events only. */
  events: EventRepository;
  /** Bot and crawler visits (bot-visit.v1): statements on bot_visits only. */
  botVisits: BotVisitRepository;
  /** Watch-only source comparison counters (migration 0015): statements on source_shadow_counts only. For the reporting route. */
  shadow: ShadowRepository;
  /**
   * The same counters for the comparison runner, WITHOUT the logger: a failed background counter write is the
   * runner's shadow_write_failed, never a db_error line that would look like a resolution database failure.
   */
  shadowCounters: ShadowRepository;
  /** SELECT 1 with a 1 s timeout; false on any error. */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export function createDb(opts: { databaseUrl: string; ssl: DbTlsInput; credentials?: DbCredentials; max?: number; logger?: Logger }): Db {
  const pool = createPool({
    databaseUrl: opts.databaseUrl,
    ssl: opts.ssl,
    ...(opts.credentials ? { credentials: opts.credentials } : {}),
    ...(opts.max !== undefined ? { max: opts.max } : {}),
  });
  const logger = opts.logger;
  return {
    pool,
    cache: createCacheRepository(pool, logger),
    usage: createUsageRepository(pool, logger),
    controls: createControlsRepository(pool, logger),
    companies: createCompanyRepository(pool, logger),
    activity: createActivityRepository(pool, logger),
    candidates: createCandidateRepository(pool),
    reporting: createReportingRepository(pool, logger),
    events: createEventRepository(pool, logger),
    botVisits: createBotVisitRepository(pool, logger),
    shadow: createShadowRepository(pool, logger),
    shadowCounters: createShadowRepository(pool),
    async ping() {
      let timer: NodeJS.Timeout | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("ping timeout")), PING_TIMEOUT_MS);
        });
        // The losing query keeps running in the background but is bounded by
        // the pool's statement_timeout.
        await Promise.race([pool.query("SELECT 1"), timeout]);
        return true;
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    async close() {
      await pool.end().catch(() => undefined);
    },
  };
}

export { applyMigrations } from "./migrate.js";
export { DbError, createPool } from "./pool.js";
export type { DbCredentials, DbTlsConfig, DbTlsInput, Pool, SslMode } from "./pool.js";
