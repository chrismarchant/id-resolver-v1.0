// Opt-in daily recovery. State is scoped to the installation and destination table.
import { completeDays, DAILY_SETTLE_MINUTES } from "./daily.mjs";
import { BigQueryError, replacePartition } from "./bigquery.mjs";
const DAY = 86400000;
const dayMs = (d) => Date.parse(d + "T00:00:00.000Z");
const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);
export function validDay(d) {
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(dayMs(d)) && dayString(dayMs(d)) === d;
}

/** Never infer a bootstrap watermark from a destination's newest row. */
export function recoveryDays(at, bootstrap, states, retentionDays) {
  if (!validDay(bootstrap)) throw new BigQueryError("verified bootstrap day required");
  const yesterday = completeDays(at, 1)[0];
  const today = dayMs(yesterday) + DAY;
  if (dayMs(bootstrap) > dayMs(yesterday)) throw new BigQueryError("bootstrap day is in the future");
  // Conservative: do not replace the partially retained boundary day.
  const oldest = today - (retentionDays - 1) * DAY;
  let next = dayMs(bootstrap) + DAY;
  const completed = new Set(states.filter(s => s.status === "loaded" || s.status === "empty_confirmed").map(s => s.day));
  while (next <= dayMs(yesterday) && completed.has(dayString(next))) next += DAY;
  if (next < oldest && next <= dayMs(yesterday)) throw new BigQueryError("recovery gap exceeds complete-day retention; operator reconciliation required");
  if (at.getTime() < today + DAILY_SETTLE_MINUTES * 60000) return [];
  const days = [];
  for (; next <= dayMs(yesterday); next += DAY) {
    if (!completed.has(dayString(next))) days.push(dayString(next));
  }
  return days;
}

/** Read a complete day, validate the partition, then checkpoint only after
 * the load is confirmed. A crash before checkpoint simply repeats the day.
 * Empty days never truncate an existing historical partition.
 */
export async function recoverDaily({ cfg, table, bootstrap, schema, read, toRowsByDay, store, accessToken, fetch, now, bigQueryOptions = {}, load = replacePartition }) {
  const at = now();
  const states = await store.list(table, bootstrap);
  const days = recoveryDays(at, bootstrap, states, cfg.retentionDays);
  const results = [];
  for (const day of days.slice(0, cfg.recoveryMaxDays)) {
    try {
      const items = await read(cfg, { from: day, to: day, fetch });
      if (items === null) throw new BigQueryError("reporting route unavailable");
      const rows = toRowsByDay(items, at.toISOString()).get(day) ?? [];
      if (rows.length !== items.length) throw new BigQueryError("source rows outside requested day");
      const existing = await store.partitionCount(table, day);
      // Retention, partial responses or source loss must not destroy a larger destination.
      if (existing > rows.length) throw new BigQueryError("source count below existing partition; reconciliation required");
      if (rows.length) await load(cfg, table, day, rows, accessToken, { fetch, ...bigQueryOptions, schema });
      const actual = await store.partitionCount(table, day);
      if (actual !== rows.length) throw new BigQueryError("destination partition count mismatch");
      const status = rows.length ? "loaded" : "empty_confirmed";
      await store.save(table, day, status, rows.length);
      results.push({ day, status, rows: rows.length });
    } catch {
      // Failure is never a completed checkpoint. Stop this table at the gap.
      try { await store.save(table, day, "failed", null); } catch { /* run fails even if checkpoint storage is down */ }
      results.push({ day, status: "failed", rows: null });
      break;
    }
  }
  return { ok: !results.some(r => r.status === "failed"), rows: results.reduce((n, r) => n + (r.rows ?? 0), 0), results, remaining: Math.max(0, days.length - results.filter(r => r.status !== "failed").length) };
}
