export class ConfigError extends Error {
  name = "ConfigError";
}

const REQUIRED = [
  "IDR_REPORTING_URL",
  "IDR_REPORTING_TOKEN",
  "IDR_WEBSITE_ID",
  "BQ_PROJECT",
  "BQ_DATASET",
  "BQ_TABLE",
  "BQ_LOCATION",
];

const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const BQ_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,1023}$/;
const LOCATION_RE = /^[A-Za-z0-9-]{2,40}$/;
const WEBSITE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const PAGE_SIZE = 500;
export const DEFAULT_ACTIVITY_TABLE = "daily_activity";
export const DEFAULT_BOT_VISITS_TABLE = "bot_visits";
export const DEFAULT_BOT_VISITS_DAYS = 3;
export const DEFAULT_EVENTS_TABLE = "browser_events";
export const MAX_BOT_VISITS_DAYS = 31;
export const DEFAULT_MAX_PAGES = 200;

export function readConfig(env) {
  const missing = REQUIRED.filter((k) => typeof env[k] !== "string" || env[k].trim() === "");
  if (missing.length > 0) throw new ConfigError(`missing configuration: ${missing.join(", ")}`);

  let url;
  try {
    url = new URL(env.IDR_REPORTING_URL.trim());
  } catch {
    throw new ConfigError("IDR_REPORTING_URL is not a valid URL");
  }
  if (url.protocol !== "https:") throw new ConfigError("IDR_REPORTING_URL must use https");
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError("IDR_REPORTING_URL must not contain credentials, a query string or a fragment");
  }

  const token = env.IDR_REPORTING_TOKEN.trim();
  if (token.length < 32) throw new ConfigError("IDR_REPORTING_TOKEN is too short");

  const websiteId = env.IDR_WEBSITE_ID.trim();
  if (!WEBSITE_ID_RE.test(websiteId)) throw new ConfigError("IDR_WEBSITE_ID is not valid");

  const project = env.BQ_PROJECT.trim();
  const dataset = env.BQ_DATASET.trim();
  const table = env.BQ_TABLE.trim();
  const location = env.BQ_LOCATION.trim();
  if (!PROJECT_RE.test(project)) throw new ConfigError("BQ_PROJECT is not a valid project id");
  if (!BQ_NAME_RE.test(dataset)) throw new ConfigError("BQ_DATASET is not a valid dataset id");
  if (!BQ_NAME_RE.test(table)) throw new ConfigError("BQ_TABLE is not a valid table id");
  if (!LOCATION_RE.test(location)) throw new ConfigError("BQ_LOCATION is not valid");

  const activityTable = (env.BQ_ACTIVITY_TABLE ?? "").trim() || DEFAULT_ACTIVITY_TABLE;
  if (!BQ_NAME_RE.test(activityTable)) throw new ConfigError("BQ_ACTIVITY_TABLE is not a valid table id");
  if (activityTable === table) throw new ConfigError("BQ_ACTIVITY_TABLE must differ from BQ_TABLE");

  const botVisitsTable = (env.BQ_BOT_VISITS_TABLE ?? "").trim() || DEFAULT_BOT_VISITS_TABLE;
  if (!BQ_NAME_RE.test(botVisitsTable)) throw new ConfigError("BQ_BOT_VISITS_TABLE is not a valid table id");
  if (botVisitsTable === table || botVisitsTable === activityTable) throw new ConfigError("BQ_BOT_VISITS_TABLE must differ from BQ_TABLE and BQ_ACTIVITY_TABLE");

  const eventsTable = (env.BQ_EVENTS_TABLE ?? "").trim() || DEFAULT_EVENTS_TABLE;
  if (!BQ_NAME_RE.test(eventsTable)) throw new ConfigError("BQ_EVENTS_TABLE is not a valid table id");
  if ([table, activityTable, botVisitsTable].includes(eventsTable)) throw new ConfigError("BQ_EVENTS_TABLE must differ from BQ_TABLE, BQ_ACTIVITY_TABLE and BQ_BOT_VISITS_TABLE");

  let botVisitsDays = DEFAULT_BOT_VISITS_DAYS;
  if (env.BQ_BOT_VISITS_DAYS !== undefined && env.BQ_BOT_VISITS_DAYS !== "") {
    botVisitsDays = Number(env.BQ_BOT_VISITS_DAYS);
    if (!Number.isInteger(botVisitsDays) || botVisitsDays < 1 || botVisitsDays > MAX_BOT_VISITS_DAYS) {
      throw new ConfigError(`BQ_BOT_VISITS_DAYS must be a whole number from 1 to ${MAX_BOT_VISITS_DAYS}`);
    }
  }

  let maxPages = DEFAULT_MAX_PAGES;
  if (env.IDR_MAX_PAGES !== undefined && env.IDR_MAX_PAGES !== "") {
    maxPages = Number(env.IDR_MAX_PAGES);
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 2000) {
      throw new ConfigError("IDR_MAX_PAGES must be a whole number from 1 to 2000");
    }
  }

  const recoveryMode = env.BQ_SYNC_RECOVERY_MODE || "legacy";
  if (!["legacy", "checkpoint"].includes(recoveryMode)) throw new ConfigError("invalid BQ_SYNC_RECOVERY_MODE");
  const recovery = {};
  if (recoveryMode === "checkpoint") {
    for (const key of ["BQ_BOT_BOOTSTRAP_DAY", "BQ_EVENTS_BOOTSTRAP_DAY"]) {
      const d = env[key];
      if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) throw new ConfigError(key + " must be a verified UTC date");
    }
    const lockBucket = env.BQ_SYNC_LOCK_BUCKET;
    if (typeof lockBucket !== "string" || !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(lockBucket)) throw new ConfigError("BQ_SYNC_LOCK_BUCKET must be a verified dedicated lock bucket");
    const installationId = env.IDR_INSTALLATION_ID;
    if (typeof installationId !== "string" || !installationId.trim() || installationId.length > 128) throw new ConfigError("IDR_INSTALLATION_ID must match the resolver installation");
    const retentionDays = Number(env.IDR_RETENTION_DAYS);
    if (!Number.isInteger(retentionDays) || retentionDays < 2 || retentionDays > 3660) throw new ConfigError("IDR_RETENTION_DAYS must match verified resolver retention (2..3660)");
    const recoveryMaxDays = Number(env.BQ_RECOVERY_MAX_DAYS || 3);
    if (!Number.isInteger(recoveryMaxDays) || recoveryMaxDays < 1 || recoveryMaxDays > 31) throw new ConfigError("BQ_RECOVERY_MAX_DAYS must be 1..31");
    if ([table, activityTable, botVisitsTable, eventsTable].includes("sync_daily_state")) throw new ConfigError("destination conflicts with recovery state");
    Object.assign(recovery, { lockBucket, installationId, botBootstrap: env.BQ_BOT_BOOTSTRAP_DAY, eventsBootstrap: env.BQ_EVENTS_BOOTSTRAP_DAY, retentionDays, recoveryMaxDays });
  }

  const sourceShadowMode = env.BQ_SOURCE_SHADOW_MODE || "off";
  if (!["off", "on"].includes(sourceShadowMode)) throw new ConfigError("invalid BQ_SOURCE_SHADOW_MODE");
  const shadow = {};
  if (sourceShadowMode === "on") {
    if (recoveryMode !== "checkpoint") throw new ConfigError("source shadow export requires checkpoint mode for shared locking");
    const start = env.BQ_SOURCE_SHADOW_START;
    if (typeof start !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(Date.parse(start)) || new Date(start).toISOString().slice(0,10) !== start) throw new ConfigError("BQ_SOURCE_SHADOW_START must be a verified UTC date");
    const installation = recovery.installationId;
    if (typeof installation !== "string" || !installation.trim() || installation.length > 128) throw new ConfigError("IDR_INSTALLATION_ID must match the resolver installation");
    if ([table, activityTable, botVisitsTable, eventsTable].includes("source_shadow_daily")) throw new ConfigError("source shadow destination conflicts with another table");
    Object.assign(shadow,{sourceShadowStart:start,sourceShadowInstallation:installation,sourceShadowTable:"source_shadow_daily"});
  }
  return {
    sourceShadowMode,
    ...shadow,
    recoveryMode,
    ...recovery,
    reportingUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    token,
    websiteId,
    project,
    dataset,
    table,
    activityTable,
    botVisitsTable,
    botVisitsDays,
    eventsTable,
    location,
    pageSize: PAGE_SIZE,
    maxPages,
  };
}
