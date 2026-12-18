import { pathToFileURL } from "node:url";

import { ACTIVITY_SCHEMA, readActivity, toActivityRows } from "./activity.mjs";
import { metadataAccessToken, replacePartition, replaceTable, tableLastModified, trackedJobFetch } from "./bigquery.mjs";
import { BOT_VISITS_SCHEMA, readBotVisits, toBotVisitRowsByDay } from "./bot-visits.mjs";
import { completeDays, dailyDue } from "./daily.mjs";
import { EVENTS_SCHEMA, readEvents, toEventRowsByDay } from "./events.mjs";
import { readConfig } from "./config.mjs";
import { readFeed } from "./feed.mjs";
import { toRows } from "./rows.mjs";
import { recoverDaily } from "./recovery.mjs";
import { createRecoveryStore } from "./recovery-store.mjs";
import { acquireRunLock } from "./run-lock.mjs";
import { readSourceShadow, readPublishedShadow, verifyShadowHistory, SOURCE_SHADOW_SCHEMA } from "./source-shadow.mjs";

/**
 * One run: company visits first (the reporting feed into BQ_TABLE), then the
 * daily activity counts (into BQ_ACTIVITY_TABLE), then, once a day, bot visits
 * (into BQ_BOT_VISITS_TABLE) and browser events (into BQ_EVENTS_TABLE). A
 * failed visit sync stops the run; the later steps are independent of each
 * other. A resolver without one of the later routes (HTTP 404, an older build)
 * skips that step without failing.
 */
export async function run({
  env = process.env,
  fetch = globalThis.fetch,
  now = () => new Date(),
  log = (entry) => console.log(JSON.stringify(entry)),
  bigQueryOptions = {},
} = {}) {
  const started = Date.now();
  let cfg;
  let accessToken;
  let rows;
  try {
    cfg = readConfig(env);
    if (cfg.recoveryMode === "checkpoint") accessToken = await metadataAccessToken({ fetch });
  } catch (e) {
    log(failure("idr_bigquery_sync", e, env.IDR_REPORTING_TOKEN, started));
    return { ok: false };
  }
  let release;
  const pendingJobs = new Set();
  if (cfg.recoveryMode === "checkpoint") {
    try {
      release = await acquireRunLock(cfg, accessToken, { fetch });
      if (!release) {
        log({severity:"ERROR",event:"idr_bigquery_run_lock",outcome:"busy"});
        return {ok:false};
      }
    } catch (e) {
      log(failure("idr_bigquery_run_lock",e,cfg.token,started));
      return {ok:false};
    }
  }
  if (release) fetch = trackedJobFetch(fetch, pendingJobs);
  const companyStep = async () => {
    try {
    const items = await readFeed(cfg, { fetch });
    const mapped = toRows(items, now().toISOString());
    rows = mapped.rows;
    accessToken ??= await metadataAccessToken({ fetch });
    const jobId = await replaceTable(cfg, rows, accessToken, { fetch, ...bigQueryOptions });
    log({
      severity: "INFO",
      event: "idr_bigquery_sync",
      outcome: "ok",
      feed_items: items.length,
      rows: rows.length,
      erased_companies: mapped.erasedCompanies,
      table: `${cfg.dataset}.${cfg.table}`,
      job_id: jobId,
      duration_ms: Date.now() - started,
    });
  } catch (e) {
    log(failure("idr_bigquery_sync", e, cfg?.token ?? env.IDR_REPORTING_TOKEN, started));
    rows = null;
  }

  };
  const activityStep = () => syncActivity({ cfg, accessToken, fetch, now, log, bigQueryOptions });
  const daily = cfg.recoveryMode === "checkpoint" ? syncRecoveredTable : syncDailyTable;
  const botStep = () => daily({
    cfg, accessToken, fetch, now, log, bigQueryOptions,
    event: "idr_bigquery_bot_visits_sync",
    table: cfg.botVisitsTable,
    bootstrap: cfg.botBootstrap,
    schema: BOT_VISITS_SCHEMA,
    read: readBotVisits,
    toRowsByDay: toBotVisitRowsByDay,
    notDeployed: "bot_visits_route_not_deployed",
  });
  const eventStep = () => daily({
    cfg, accessToken, fetch, now, log, bigQueryOptions,
    event: "idr_bigquery_events_sync",
    table: cfg.eventsTable,
    bootstrap: cfg.eventsBootstrap,
    schema: EVENTS_SCHEMA,
    read: readEvents,
    toRowsByDay: toEventRowsByDay,
    notDeployed: "events_route_not_deployed",
  });

  let activity, bots, events, shadow;
  const shadowStep = () => cfg.sourceShadowMode === "on" ? syncSourceShadow({cfg,fetch,now,log,bigQueryOptions,accessToken}) : Promise.resolve(null);
  if (cfg.recoveryMode === "checkpoint") {
    [, activity, bots, events, shadow] = await Promise.all([companyStep(), activityStep(), botStep(), eventStep(), shadowStep()]);
  } else {
    await companyStep();
    if (rows === null) return { ok: false };
    activity = await activityStep();
    bots = await botStep();
    events = await eventStep();
  }
  let ok = rows !== null && activity.ok && bots.ok && events.ok && (shadow?.ok ?? true);
  // Ordinary source failures are retryable; retain the lock only when a
  // submitted BigQuery job has no definitive terminal outcome.
  if (release && pendingJobs.size === 0) {
    try { await release(); } catch(e) { log(failure("idr_bigquery_run_lock",e,cfg.token,started)); ok=false; }
  } else if (release) {
    log({severity:"ERROR",event:"idr_bigquery_run_lock",outcome:"retained_ambiguous_jobs",job_ids:[...pendingJobs]});
  }
  if (cfg.recoveryMode === "checkpoint") log({ severity: ok ? "INFO" : "ERROR", event: "idr_bigquery_run_summary", outcome: ok ? "ok" : "failed", company_rows: rows?.length ?? null, activity_rows: activity.rows, bot_days: bots.results ?? [], event_days: events.results ?? [], bot_remaining: bots.remaining ?? null, event_remaining: events.remaining ?? null });
  return { ok, rows: rows?.length ?? null, activity_rows: activity.rows, bot_visit_rows: bots.rows, event_rows: events.rows, ...(shadow ? {source_shadow_rows:shadow.rows} : {}) };
}

/**
 * One daily table (bot visits, browser events), once a day: the last
 * BQ_BOT_VISITS_DAYS complete UTC days, each replacing its own day partition.
 * Skipped (not failed) when not due yet today or when the resolver does not
 * serve the route. Returns { ok, rows } (rows null when skipped or failed).
 */
async function syncDailyTable({ cfg, accessToken, fetch, now, log, bigQueryOptions, event, table: tableId, schema, read, toRowsByDay, notDeployed }) {
  const started = Date.now();
  const table = `${cfg.dataset}.${tableId}`;
  const skip = (reason) => {
    log({ severity: "INFO", event, outcome: "skipped", reason, table, duration_ms: Date.now() - started });
    return { ok: true, rows: null };
  };
  try {
    const at = now();
    const lastModified = await tableLastModified(cfg, tableId, accessToken, { fetch });
    const due = dailyDue(at, lastModified);
    if (!due.due) return skip(due.reason);
    const days = completeDays(at, cfg.botVisitsDays);
    const items = await read(cfg, { from: days[0], to: days[days.length - 1], fetch });
    if (items === null) return skip(notDeployed);
    const byDay = toRowsByDay(items, at.toISOString());
    const jobs = [];
    for (const day of days) {
      const rows = byDay.get(day);
      if (!rows || rows.length === 0) continue;
      jobs.push(await replacePartition(cfg, tableId, day, rows, accessToken, { fetch, ...bigQueryOptions, schema }));
    }
    log({ severity: "INFO", event, outcome: "ok", from: days[0], to: days[days.length - 1], days_loaded: jobs.length, rows: items.length, table, duration_ms: Date.now() - started });
    return { ok: true, rows: items.length };
  } catch (e) {
    log(failure(event, e, cfg.token, started));
    return { ok: false, rows: null };
  }
}

/** Checkpoint mode is a separate failure boundary for each daily table. */
async function syncRecoveredTable({ cfg, accessToken, fetch, now, log, bigQueryOptions, event, table, bootstrap, schema, read, toRowsByDay }) {
  const started = Date.now();
  try {
    const store = createRecoveryStore(cfg, accessToken, { fetch, ...bigQueryOptions });
    const result = await recoverDaily({ cfg, table, bootstrap, schema, read, toRowsByDay, store, accessToken, fetch, now, bigQueryOptions });
    log({ severity: result.ok ? "INFO" : "ERROR", event, outcome: result.ok ? "ok" : "failed", table, rows: result.rows, days: result.results, remaining: result.remaining, duration_ms: Date.now() - started });
    try {
      const freshness = await store.freshness(table, now());
      log({ severity: freshness.stale ? "WARNING" : "INFO", event: "idr_bigquery_freshness", table, stale: freshness.stale, age_seconds: freshness.ageSeconds, threshold_seconds: 93600 });
    } catch {
      log({ severity: "ERROR", event: "idr_bigquery_freshness", table, outcome: "failed" });
      return { ...result, ok: false };
    }
    return result;
  } catch (e) {
    log(failure(event, e, cfg.token, started));
    return { ok: false, rows: null };
  }
}

async function syncSourceShadow({cfg,fetch,now,log,bigQueryOptions,accessToken}) {
  const started=Date.now();
  try {
    const rows=await readSourceShadow(cfg,{fetch,now});
    // Never truncate history merely because the endpoint has returned no counters.
    if (!rows.length) throw new Error("source shadow history is empty; verify installation and start date");
    const token=accessToken;
    verifyShadowHistory(await readPublishedShadow(cfg,token,{fetch,...bigQueryOptions}),rows);
    const jobId=await replaceTable(cfg,rows,token,{fetch,...bigQueryOptions,table:cfg.sourceShadowTable,schema:SOURCE_SHADOW_SCHEMA});
    log({severity:"INFO",event:"idr_bigquery_source_shadow_sync",outcome:"ok",rows:rows.length,table:cfg.sourceShadowTable,job_id:jobId,duration_ms:Date.now()-started});
    return {ok:true,rows:rows.length};
  } catch(e) {
    log(failure("idr_bigquery_source_shadow_sync",e,cfg.token,started));
    return {ok:false,rows:null};
  }
}

/** Daily activity counts into BQ_ACTIVITY_TABLE. Returns { ok, rows } (rows null when skipped or failed). */
async function syncActivity({ cfg, accessToken, fetch, now, log, bigQueryOptions }) {
  const started = Date.now();
  const table = `${cfg.dataset}.${cfg.activityTable}`;
  try {
    const activity = await readActivity(cfg, { fetch, now });
    if (activity === null) {
      log({ severity: "INFO", event: "idr_bigquery_activity_sync", outcome: "skipped", reason: "activity_route_not_deployed", table, duration_ms: Date.now() - started });
      return { ok: true, rows: null };
    }
    const rows = toActivityRows(activity, now().toISOString());
    const jobId = await replaceTable(cfg, rows, accessToken, { fetch, ...bigQueryOptions, table: cfg.activityTable, schema: ACTIVITY_SCHEMA });
    log({ severity: "INFO", event: "idr_bigquery_activity_sync", outcome: "ok", period: activity.period, rows: rows.length, table, job_id: jobId, duration_ms: Date.now() - started });
    return { ok: true, rows: rows.length };
  } catch (e) {
    log(failure("idr_bigquery_activity_sync", e, cfg.token, started));
    return { ok: false, rows: null };
  }
}

function failure(event, e, secret, started) {
  return {
    severity: "ERROR",
    event,
    outcome: "failed",
    error: redact(`${e?.name ?? "Error"}: ${e?.message ?? String(e)}`, secret),
    duration_ms: Date.now() - started,
  };
}

export function redact(text, secret) {
  if (typeof secret !== "string" || secret.length < 8) return text;
  return text.split(secret).join("[redacted]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await run();
  if (!result.ok) process.exitCode = 1;
}
