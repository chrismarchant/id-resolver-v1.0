/**
 * Bounded runtime configuration. Every value is validated with explicit
 * bounds so a mis-set variable cannot disable a safety control silently.
 * Secrets are read once and never logged; `describeConfig()` returns only
 * non-secret values.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { IDENTIFIER_PATTERN } from "../contracts/api.js";
import { EVENT_CONSENT_MODES } from "../contracts/event.js";
import { parseCaCert, parseTlsPins, SSL_MODES, type DbTlsConfig } from "../db/tls.js";
import { DEFAULT_RUNTIME_ROLE, RUNTIME_PASSWORD_PATTERN, RUNTIME_ROLE_PATTERN } from "../db/runtime-role.js";
import { HOSTING_RANGES_MODES } from "../ip/hosting-ranges.js";
import { canonicaliseDomain } from "../resolution/qualify.js";

export const SHADOW_SOURCES_MODES = ["off", "on", "enforce"] as const;

const intInRange = (min: number, max: number, def: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

const boolFromString = (def: boolean) =>
  z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .default(def ? "true" : "false")
    .transform((v) => v === true || v === "true" || v === "1");

const csv = (def: string[]) =>
  z
    .string()
    .default(def.join(","))
    .transform((s) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter((x) => x.length > 0),
    );

const identifier = z.string().regex(IDENTIFIER_PATTERN, "lowercase letters, digits, hyphens; 1-63 chars");

export const ConfigSchema = z.object({
  NODE_ENV: z.enum(["production", "development", "test"]).default("production"),
  PORT: intInRange(1, 65535, 8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug"]).default("info"),

  INSTALLATION_ID: identifier,
  WEBSITE_ID: identifier,

  // Secrets (never logged)
  RESOLVER_AUTH_TOKEN: z.string().min(32).max(256),
  /** Read-only reporting credential for the Insights project. Unset = reporting routes refuse every request. */
  REPORTING_AUTH_TOKEN: z.string().min(32).max(256).optional(),
  IP_HMAC_SECRET: z.string().min(32).max(512),
  IP_HMAC_KEY_VERSION: intInRange(1, 1_000_000, 1),
  ENRICH_API_KEY: z.string().max(512).default(""),
  DATABASE_URL: z.string().url().max(2048),

  // Database TLS (src/db/tls.ts; RUNTIME.md "Database TLS")
  DATABASE_SSL: z.enum(SSL_MODES).default("require"),
  /** verify-pinned only: SHA-256 fingerprint(s) of the server's leaf certificate, "current" or "current,next". */
  DATABASE_TLS_PIN_SHA256: z.string().max(400).optional(),
  /** PEM CA bundle: trust anchors for require; an additional chain check for verify-pinned. Not a secret. */
  DATABASE_CA_CERT: z.string().max(65_536).optional(),
  /** DATABASE_SSL=no-verify is refused when NODE_ENV=production unless this is set (development deployment only). */
  ALLOW_UNVERIFIED_DATABASE_TLS: boolFromString(false),

  // Database roles (src/db/runtime-role.ts; RUNTIME.md "Database roles")
  /** The least-privilege login role the service connects as; created and granted by the migrate step. */
  DATABASE_RUNTIME_ROLE: z.string().regex(RUNTIME_ROLE_PATTERN, "lowercase letters, digits, underscore; 1-63 chars; not starting with a digit or pg_").default(DEFAULT_RUNTIME_ROLE),
  /** Secret. Set = role separation on: migrate sets the role's password, the service logs in with it. */
  DATABASE_RUNTIME_PASSWORD: z.string().regex(RUNTIME_PASSWORD_PATTERN, "32-256 printable ASCII characters, no '%' (use openssl rand -hex 32)").optional(),
  /** NODE_ENV=production refuses to run as the DATABASE_URL owner role unless this is set (development deployment only). */
  ALLOW_OWNER_DATABASE_ROLE: boolFromString(false),

  // Provider
  PROVIDER_MODE: z.enum(["live", "mock", "disabled"]).default("disabled"),
  /** The mock provider is refused when NODE_ENV=production unless this is set (isolated development deployment only). */
  ALLOW_MOCK_PROVIDER: boolFromString(false),
  ENRICH_API_BASE_URL: z.string().url().max(512).default("https://dev.enrich.so/api/v3"),
  ENRICH_AUTH_HEADER: z.enum(["x-api-key", "authorization-bearer"]).default("x-api-key"),
  ENRICH_TIMEOUT_MS: intInRange(200, 10_000, 2_500),

  // Request handling (single-process runtime, CHR-70)
  REQUEST_DEADLINE_MS: intInRange(300, 15_000, 4_000),
  PERSIST_FAILURE_MODE: z.enum(["legacy", "retryable"]).default("legacy"),
  /** Resolution jobs executing at once in this process; one more is refused with 503 overloaded. */
  MAX_CONCURRENT_JOBS: intInRange(1, 64, 8),
  /** The event-loop watchdog kills the process when the loop has been blocked longer than this. */
  EVENT_LOOP_BLOCK_EXIT_MS: intInRange(1_000, 60_000, 10_000),
  RATE_LIMIT_PER_MINUTE: intInRange(1, 100_000, 600),
  AUTH_FAILURE_LIMIT_PER_MINUTE: intInRange(1, 100_000, 60),
  BODY_LIMIT_BYTES: intInRange(128, 8_192, 1_024),
  SHUTDOWN_GRACE_MS: intInRange(500, 30_000, 8_000),

  // Enrichment controls
  ENRICHMENT_ENABLED: boolFromString(true),
  PERIOD_CALL_CAP: intInRange(0, 10_000_000, 1_000),
  /**
   * Provider calls per usage period that may be charged (Enrich charges for a
   * returned domain). Each call holds a slot until its answer proves it was not
   * charged. Unset: no limit beyond PERIOD_CALL_CAP.
   */
  PERIOD_RESOLVED_CAP: z.coerce.number().int().min(0).max(10_000_000).optional(),
  USAGE_PERIOD: z.enum(["day", "month"]).default("month"),

  // Cache policy (seconds)
  TTL_QUALIFIED_S: intInRange(60, 90 * 86_400, 7 * 86_400),
  TTL_NO_MATCH_S: intInRange(60, 30 * 86_400, 86_400),
  TTL_EXCLUDED_S: intInRange(60, 90 * 86_400, 7 * 86_400),
  TTL_UNKNOWN_S: intInRange(60, 30 * 86_400, 86_400),
  TTL_PROVIDER_ERROR_S: intInRange(10, 86_400, 600),
  TTL_UNCERTAIN_S: intInRange(60, 7 * 86_400, 3_600),
  LEASE_MS: intInRange(500, 60_000, 6_000),
  PENDING_WAIT_MS: intInRange(0, 10_000, 1_500),
  PENDING_POLL_MS: intInRange(10, 1_000, 75),
  /** Period of the maintenance run (expired cache rows and observation retention); it also runs once at startup. */
  CACHE_PRUNE_INTERVAL_S: intInRange(30, 86_400, 600),
  /** Rows per delete statement; a run repeats batches until one comes back short or its budget is spent. */
  CACHE_PRUNE_BATCH: intInRange(10, 100_000, 1_000),
  /** Time budget of one maintenance run; must be below the interval. A run that exhausts it logs maintenance_backlog. */
  CACHE_PRUNE_BUDGET_MS: intInRange(1_000, 300_000, 20_000),
  /**
   * Observation retention (owner decision D3): a bounded synchronisation
   * buffer, not commercial history. REQUIRED with no default: the operator
   * must choose it, longer than the longest Insights sync outage to be
   * tolerated (see RUNTIME.md). Companies and scope stats are never pruned.
   */
  OBSERVATION_RETENTION_DAYS: z
    .string({ error: (issue) => (issue.input === undefined ? "required: whole days 1-365, no default (owner decision D3)" : "must be whole days 1-365") })
    .regex(/^[0-9]{1,3}$/, "must be whole days 1-365")
    .transform(Number)
    .pipe(z.number().int().min(1, "must be at least 1 day").max(365, "must be at most 365 days")),

  // Browser events (contract event.v1, CHR-64; owner decision D4)
  /** POST /v1/events exists only when true; otherwise it answers 404 like any unknown route. Default off. */
  EVENTS_ENABLED: boolFromString(false),
  /** `required` (default): an event with consent `not_required` is refused with 403 consent_required. `not_required` accepts both values. */
  EVENT_CONSENT_MODE: z.enum(EVENT_CONSENT_MODES).default("required"),

  // Bot and crawler visits (contract bot-visit.v1)
  /** POST /v1/bot-visits exists unless false; then it answers 404 like any unknown route. Default on. */
  BOT_VISITS_ENABLED: boolFromString(true),

  // Qualification policy
  QUALIFIED_USAGE_TYPES: csv(["COM", "ORG", "GOV", "EDU", "MIL", "LIB"]),
  EXCLUDED_USAGE_TYPES: csv(["ISP", "MOB", "DCH", "CDN", "SES", "AIC", "RSV"]),
  DENIED_DOMAINS: csv([]),
  /**
   * Network-owner guard: a qualifying result is excluded when its organisation is the network operator (by name,
   * or by the provider's ISP field) and the name does not belong to the domain (src/resolution/qualify.ts). Default on.
   */
  NETWORK_OWNER_GUARD: boolFromString(true),
  /** RFC 5737/3849 documentation ranges are ineligible in production; tests enable them. */
  ALLOW_DOCUMENTATION_RANGES: boolFromString(false),
  /**
   * Published cloud and crawler ranges (data/hosting-ranges.json, RUNTIME.md "Hosting ranges").
   * off (default): not loaded. shadow: a match is logged (hosting_range) and the lookup goes ahead.
   * enforce: a match is answered excluded with no provider call.
   */
  HOSTING_RANGES_MODE: z.enum(HOSTING_RANGES_MODES).default("off"),

  // Watch-only source comparison (src/shadow/, RUNTIME.md "Source comparison"; contract source-shadow.v1).
  /**
   * off (default): nothing is loaded, no request is sent. on: every cache miss is also looked up in the
   * configured sources below and daily aggregate counts are stored; resolution outcomes never change.
   */
  SHADOW_SOURCES_MODE: z.enum(SHADOW_SOURCES_MODES).default("off"),
  /** Candidate recording is separate from confirmed resolution. */
  WATERFALL_CANDIDATES_MODE: z.enum(["off", "record"]).default("off"),
  WATERFALL_OWN_DOMAINS: csv([]),
  PREFILTER_VETO_RULE: z.enum(["any", "both"]).default("any"),
  PREFILTER_AUDIT_RATE: z.coerce.number().min(0).max(1).default(0),
  /** Secret. ipapi.is key; unset (empty) = the source is not used. At least 8 characters when set. */
  IPAPI_IS_API_KEY: z.string().max(512).default(""),
  /** Secret. IPLocate key; unset (empty) = the source is not used. At least 8 characters when set. */
  IPLOCATE_API_KEY: z.string().max(512).default(""),
  /** Requests per UTC day, reserved atomically in the database (free tiers allow 1,000 a day). 0 = none. */
  SHADOW_IPAPI_DAILY_LIMIT: intInRange(0, 100_000, 900),
  SHADOW_IPLOCATE_DAILY_LIMIT: intInRange(0, 100_000, 900),
  /** Per-source HTTP timeout. */
  SHADOW_TIMEOUT_MS: intInRange(200, 10_000, 2_000),
  /** Addresses looked up at once. SHADOW_QUEUE_MAX: addresses being measured at once (queued, looked up, waiting for Enrich or the write); more are dropped (counted). */
  SHADOW_CONCURRENCY: intInRange(1, 32, 4),
  SHADOW_QUEUE_MAX: intInRange(1, 10_000, 200),
  /** IPNetDB prefix database (downloaded weekly, looked up locally). Only used when SHADOW_SOURCES_MODE=on. */
  IPNETDB_ENABLED: boolFromString(true),
  IPNETDB_MANIFEST_URL: z.string().url().max(512).default("https://ipnetdb.com/latest.json"),
  /** Where the database file (about 200 MB) is downloaded; the loader only ever touches its own files here. */
  IPNETDB_DIR: z.string().min(1).max(1024).default(join(tmpdir(), "ipnetdb")),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Shortest accepted key for an extra source (a shorter value is a mistake, not a key). */
export const SHADOW_KEY_MIN_LENGTH = 8;

/** Minimum shutdown time beyond one request deadline, so in-flight jobs can settle before the process exits. */
export const SHUTDOWN_DRAIN_MARGIN_MS = 500;

export const SECRET_KEYS = [
  "RESOLVER_AUTH_TOKEN",
  "REPORTING_AUTH_TOKEN",
  "IP_HMAC_SECRET",
  "ENRICH_API_KEY",
  "DATABASE_URL",
  "DATABASE_RUNTIME_PASSWORD",
  "IPAPI_IS_API_KEY",
  "IPLOCATE_API_KEY",
] as const;

/** Kept out of describeConfig (not secret, but large and of no use in a log line). */
const UNLOGGED_KEYS = ["DATABASE_CA_CERT", "WATERFALL_OWN_DOMAINS"] as const;

/**
 * Variables that existed in V0.1 / before CHR-70 and no longer have any
 * effect. Setting one is refused rather than silently ignored, so an operator
 * never believes a bound (e.g. a concurrency limit) is in force when it is not.
 */
export const REMOVED_VARIABLES: Readonly<Record<string, string>> = {
  MAX_CONCURRENT_CHILDREN: "use MAX_CONCURRENT_JOBS (single-process runtime)",
  CHILD_HARD_KILL_GRACE_MS: "no replacement (there are no child processes)",
  RUN_MIGRATIONS_ON_START: "no replacement (migrations run only as the deploy pre-step: node dist/db/migrate.js)",
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const removed = Object.keys(REMOVED_VARIABLES).filter((k) => env[k] !== undefined);
  if (removed.length > 0) {
    throw new ConfigError(`invalid configuration: removed variable(s) set: ${removed.map((k) => `${k} (${REMOVED_VARIABLES[k]})`).join("; ")}`);
  }
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    // Only variable names are reported, never values.
    const names = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(`invalid configuration: ${names.join("; ")}`);
  }
  const cfg = parsed.data;
  if (cfg.WATERFALL_CANDIDATES_MODE === "record") {
    if (cfg.SHADOW_SOURCES_MODE === "off") throw new ConfigError("invalid configuration: WATERFALL_CANDIDATES_MODE=record requires active SHADOW_SOURCES_MODE");
    if (cfg.WATERFALL_OWN_DOMAINS.length === 0 || cfg.WATERFALL_OWN_DOMAINS.some(d => canonicaliseDomain(d) === null)) throw new ConfigError("invalid configuration: WATERFALL_OWN_DOMAINS must contain explicitly configured valid site domains when recording candidates");
  }
  resolveDatabaseTls(cfg);
  resolveRuntimeCredentials(cfg);
  if (cfg.PROVIDER_MODE === "mock" && cfg.NODE_ENV === "production" && !cfg.ALLOW_MOCK_PROVIDER) {
    throw new ConfigError("invalid configuration: PROVIDER_MODE=mock is refused when NODE_ENV=production unless ALLOW_MOCK_PROVIDER=true");
  }
  if (cfg.PROVIDER_MODE === "live" && cfg.ENRICH_API_KEY.length < 8) {
    throw new ConfigError("invalid configuration: ENRICH_API_KEY required when PROVIDER_MODE=live");
  }
  if (cfg.ENRICH_TIMEOUT_MS >= cfg.REQUEST_DEADLINE_MS) {
    throw new ConfigError("invalid configuration: ENRICH_TIMEOUT_MS must be below REQUEST_DEADLINE_MS");
  }
  if (cfg.LEASE_MS <= cfg.ENRICH_TIMEOUT_MS) {
    throw new ConfigError("invalid configuration: LEASE_MS must exceed ENRICH_TIMEOUT_MS");
  }
  if (cfg.REPORTING_AUTH_TOKEN !== undefined && cfg.REPORTING_AUTH_TOKEN === cfg.RESOLVER_AUTH_TOKEN) {
    throw new ConfigError("invalid configuration: REPORTING_AUTH_TOKEN must differ from RESOLVER_AUTH_TOKEN");
  }
  if (cfg.CACHE_PRUNE_BUDGET_MS >= cfg.CACHE_PRUNE_INTERVAL_S * 1000) {
    throw new ConfigError("invalid configuration: CACHE_PRUNE_BUDGET_MS must be below CACHE_PRUNE_INTERVAL_S x 1000");
  }
  if (cfg.SHUTDOWN_GRACE_MS < cfg.REQUEST_DEADLINE_MS + SHUTDOWN_DRAIN_MARGIN_MS) {
    throw new ConfigError(`invalid configuration: SHUTDOWN_GRACE_MS must be at least REQUEST_DEADLINE_MS + ${SHUTDOWN_DRAIN_MARGIN_MS}`);
  }
  for (const k of ["IPAPI_IS_API_KEY", "IPLOCATE_API_KEY"] as const) {
    if (cfg[k].length > 0 && cfg[k].length < SHADOW_KEY_MIN_LENGTH) {
      throw new ConfigError(`invalid configuration: ${k} must be at least ${SHADOW_KEY_MIN_LENGTH} characters when set (leave it unset to not use the source)`);
    }
  }
  if (new URL(cfg.IPNETDB_MANIFEST_URL).protocol !== "https:") {
    throw new ConfigError("invalid configuration: IPNETDB_MANIFEST_URL must use https");
  }
  return cfg;
}

export interface ShadowSourcesState {
  mode: "on" | "off" | "enforce";
  ipapi: "active" | "no_key" | "off";
  iplocate: "active" | "no_key" | "off";
  ipnetdb: "enabled" | "disabled" | "off";
}

/** Which extra sources the comparison uses (names and states only, never a key). */
export function shadowSourcesState(cfg: Config): ShadowSourcesState {
  if (cfg.SHADOW_SOURCES_MODE === "off") return { mode: "off", ipapi: "off", iplocate: "off", ipnetdb: "off" };
  const key = (v: string) => (v.length >= SHADOW_KEY_MIN_LENGTH ? "active" : "no_key");
  return { mode: cfg.SHADOW_SOURCES_MODE, ipapi: key(cfg.IPAPI_IS_API_KEY), iplocate: key(cfg.IPLOCATE_API_KEY), ipnetdb: cfg.IPNETDB_ENABLED ? "enabled" : "disabled" };
}

/** The variables the database TLS policy reads (shared by the service, migrate and the ops commands). */
export type DatabaseTlsSettings = Pick<Config, "NODE_ENV" | "DATABASE_SSL" | "DATABASE_TLS_PIN_SHA256" | "DATABASE_CA_CERT" | "ALLOW_UNVERIFIED_DATABASE_TLS">;

/**
 * The validated TLS configuration for every database connection path.
 * Production (NODE_ENV=production, the default) refuses `disable` always and
 * `no-verify` unless ALLOW_UNVERIFIED_DATABASE_TLS=true. Throws ConfigError
 * naming variables only.
 */
export function resolveDatabaseTls(cfg: DatabaseTlsSettings): DbTlsConfig {
  const mode = cfg.DATABASE_SSL;
  const production = cfg.NODE_ENV === "production";
  if (production && mode === "disable") {
    throw new ConfigError("invalid configuration: DATABASE_SSL=disable is refused when NODE_ENV=production (use verify-pinned or require)");
  }
  if (production && mode === "no-verify" && !cfg.ALLOW_UNVERIFIED_DATABASE_TLS) {
    throw new ConfigError(
      "invalid configuration: DATABASE_SSL=no-verify is refused when NODE_ENV=production unless ALLOW_UNVERIFIED_DATABASE_TLS=true (development deployment only; use verify-pinned)",
    );
  }
  if (cfg.DATABASE_TLS_PIN_SHA256 !== undefined && mode !== "verify-pinned") {
    throw new ConfigError("invalid configuration: DATABASE_TLS_PIN_SHA256 is only used with DATABASE_SSL=verify-pinned");
  }
  if (cfg.DATABASE_CA_CERT !== undefined && mode !== "require" && mode !== "verify-pinned") {
    throw new ConfigError("invalid configuration: DATABASE_CA_CERT is only used with DATABASE_SSL=require or verify-pinned");
  }
  let pins: string[] | undefined;
  let caCert: string | undefined;
  try {
    if (mode === "verify-pinned") {
      if (cfg.DATABASE_TLS_PIN_SHA256 === undefined) throw new Error("DATABASE_SSL=verify-pinned requires DATABASE_TLS_PIN_SHA256");
      pins = parseTlsPins(cfg.DATABASE_TLS_PIN_SHA256);
    }
    if (cfg.DATABASE_CA_CERT !== undefined) caCert = parseCaCert(cfg.DATABASE_CA_CERT);
  } catch (e) {
    // The parsers' messages name variables only.
    throw new ConfigError(`invalid configuration: ${(e as Error).message}`);
  }
  return { mode, ...(pins ? { pins } : {}), ...(caCert ? { caCert } : {}) };
}

export type DatabaseRoleSettings = Pick<Config, "NODE_ENV" | "DATABASE_URL" | "DATABASE_RUNTIME_ROLE" | "DATABASE_RUNTIME_PASSWORD" | "ALLOW_OWNER_DATABASE_ROLE">;

/** The DATABASE_URL user name (decoded), or "" when the URL has none or cannot be parsed. */
export function databaseUrlUser(databaseUrl: string): string {
  try {
    return decodeURIComponent(new URL(databaseUrl).username);
  } catch {
    return "";
  }
}

/**
 * The service's login: the runtime role when DATABASE_RUNTIME_PASSWORD is set,
 * otherwise undefined (the DATABASE_URL user, i.e. the owner). Production
 * refuses the owner unless ALLOW_OWNER_DATABASE_ROLE=true. Throws ConfigError
 * naming variables only.
 */
export function resolveRuntimeCredentials(cfg: DatabaseRoleSettings): { user: string; password: string } | undefined {
  if (cfg.DATABASE_RUNTIME_PASSWORD !== undefined) {
    if (cfg.DATABASE_RUNTIME_ROLE === databaseUrlUser(cfg.DATABASE_URL)) {
      throw new ConfigError("invalid configuration: DATABASE_RUNTIME_ROLE must differ from the DATABASE_URL user (the owner that runs migrations)");
    }
    return { user: cfg.DATABASE_RUNTIME_ROLE, password: cfg.DATABASE_RUNTIME_PASSWORD };
  }
  if (cfg.NODE_ENV === "production" && !cfg.ALLOW_OWNER_DATABASE_ROLE) {
    throw new ConfigError(
      "invalid configuration: NODE_ENV=production requires the separate runtime database role: set DATABASE_RUNTIME_PASSWORD (see RUNTIME.md), or ALLOW_OWNER_DATABASE_ROLE=true on a development deployment only",
    );
  }
  return undefined;
}

const DatabaseTlsSchema = ConfigSchema.pick({
  NODE_ENV: true,
  DATABASE_SSL: true,
  DATABASE_TLS_PIN_SHA256: true,
  DATABASE_CA_CERT: true,
  ALLOW_UNVERIFIED_DATABASE_TLS: true,
});

/**
 * For the CLIs (migrate, ops commands): the same TLS policy as the service,
 * read from the environment (NODE_ENV defaults to production there too), and
 * one warning line per dev-only override that is set. Throws ConfigError
 * naming variables only.
 */
export function loadDatabaseTls(env: NodeJS.ProcessEnv = process.env): { tls: DbTlsConfig; warnings: string[] } {
  const parsed = DatabaseTlsSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(`invalid configuration: ${names.join("; ")}`);
  }
  const tls = resolveDatabaseTls(parsed.data);
  const warnings: string[] = [];
  if (parsed.data.ALLOW_UNVERIFIED_DATABASE_TLS) {
    warnings.push(
      parsed.data.NODE_ENV === "production" && parsed.data.DATABASE_SSL === "no-verify"
        ? "warning: override ALLOW_UNVERIFIED_DATABASE_TLS is active: the database certificate is not verified (development deployment only)"
        : "warning: override ALLOW_UNVERIFIED_DATABASE_TLS is set but has no effect; remove it",
    );
  }
  return { tls, warnings };
}

export interface OverrideState {
  variable: "ALLOW_MOCK_PROVIDER" | "ALLOW_UNVERIFIED_DATABASE_TLS" | "ALLOW_OWNER_DATABASE_ROLE";
  /** active: it is relaxing a production control right now; inert: set but without effect (remove it). */
  state: "active" | "inert";
}

/** Every dev-only override that is set, and whether it is in effect. Logged as warnings at startup (names only). */
export function configOverrides(cfg: Config): OverrideState[] {
  const production = cfg.NODE_ENV === "production";
  const out: OverrideState[] = [];
  if (cfg.ALLOW_MOCK_PROVIDER) out.push({ variable: "ALLOW_MOCK_PROVIDER", state: production && cfg.PROVIDER_MODE === "mock" ? "active" : "inert" });
  if (cfg.ALLOW_UNVERIFIED_DATABASE_TLS) out.push({ variable: "ALLOW_UNVERIFIED_DATABASE_TLS", state: production && cfg.DATABASE_SSL === "no-verify" ? "active" : "inert" });
  if (cfg.ALLOW_OWNER_DATABASE_ROLE) out.push({ variable: "ALLOW_OWNER_DATABASE_ROLE", state: production && cfg.DATABASE_RUNTIME_PASSWORD === undefined ? "active" : "inert" });
  return out;
}

/**
 * Removes the secrets from the live process environment once the validated
 * configuration holds them, so no later code path (a dependency reading
 * process.env, a diagnostic dump) can pick them up from there. The
 * environment the process was started with is unchanged (/proc/<pid>/environ
 * is fixed at exec); that copy is protected by the platform, not by this.
 */
export function scrubSecretEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const k of SECRET_KEYS) delete env[k];
}

/** Non-secret view for startup logging. */
export function describeConfig(cfg: Config): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if ((SECRET_KEYS as readonly string[]).includes(k) || (UNLOGGED_KEYS as readonly string[]).includes(k)) continue;
    if (v === undefined) continue;
    out[k] = v as string | number | boolean | string[];
  }
  out["REPORTING_ENABLED"] = cfg.REPORTING_AUTH_TOKEN !== undefined;
  // Which extra sources are configured, never their keys.
  const shadow = shadowSourcesState(cfg);
  out["SHADOW_IPAPI"] = shadow.ipapi;
  out["SHADOW_IPLOCATE"] = shadow.iplocate;
  out["SHADOW_IPNETDB"] = shadow.ipnetdb;
  return out;
}
