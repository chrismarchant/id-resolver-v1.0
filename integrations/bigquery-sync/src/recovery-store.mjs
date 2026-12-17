// BigQuery-backed recovery state. Parameterised values, validated identifiers.
import { BigQueryError, waitForJob } from "./bigquery.mjs";
import { randomUUID } from "node:crypto";
import { validDay } from "./recovery.mjs";
const API = "https://bigquery.googleapis.com/bigquery/v2";
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,1023}$/;
const param = (name, type, value) => ({ name, parameterType: { type }, parameterValue: { value: value === null ? null : String(value) } });

export function createRecoveryStore(cfg, accessToken, { fetch = globalThis.fetch, ...opts } = {}) {
  const state = "`" + cfg.project + "." + cfg.dataset + ".sync_daily_state`";
  const headers = { authorization: "Bearer " + accessToken, "content-type": "application/json" };
  const tableName = (table) => {
    if (!NAME.test(table) || ![cfg.botVisitsTable, cfg.eventsTable].includes(table)) throw new BigQueryError("invalid recovery table");
    return "`" + cfg.project + "." + cfg.dataset + "." + table + "`";
  };
  const scope = (table) => {
    tableName(table);
    return [param("installation", "STRING", cfg.installationId), param("website", "STRING", cfg.websiteId), param("table", "STRING", table)];
  };
  async function query(sql, parameters) {
    const jobId = "idr_recovery_" + randomUUID().replaceAll("-", "");
    const response = await fetch(API + "/projects/" + cfg.project + "/jobs", {
      method: "POST", headers,
      body: JSON.stringify({ jobReference: { projectId: cfg.project, jobId, location: cfg.location }, configuration: {
        labels: { source: "idr-bigquery-sync" },
        query: { query: sql, useLegacySql: false, parameterMode: "NAMED", queryParameters: parameters },
      } }),
    });
    if (!response.ok) throw new BigQueryError("recovery query refused: HTTP " + response.status);
    await waitForJob(cfg, jobId, accessToken, { fetch, ...opts });
    const result = await fetch(API + "/projects/" + cfg.project + "/queries/" + jobId + "?location=" + encodeURIComponent(cfg.location) + "&maxResults=10000", { headers });
    if (!result.ok) throw new BigQueryError("recovery query results unavailable: HTTP " + result.status);
    const body = await result.json();
    if (!body.jobComplete || body.pageToken || body.errors?.length) throw new BigQueryError("incomplete recovery query result");
    return (body.rows ?? []).map(row => row.f.map(field => field.v));
  }
  return {
    async freshness(table, at) {
      const column = table === cfg.botVisitsTable ? "observed_at" : "occurred_at";
      const rows = await query("SELECT TIMESTAMP_DIFF(@at, MAX(" + column + "), SECOND) FROM " + tableName(table), [param("at", "TIMESTAMP", at.toISOString())]);
      if (rows.length !== 1 || rows[0].length !== 1) throw new BigQueryError("invalid freshness result");
      const ageSeconds = rows[0][0] === null ? null : Number(rows[0][0]);
      if (ageSeconds !== null && !Number.isSafeInteger(ageSeconds)) throw new BigQueryError("invalid freshness age");
      return { ageSeconds, stale: ageSeconds === null || ageSeconds > 26 * 3600 };
    },
    async list(table, bootstrap) {
      if (!validDay(bootstrap)) throw new BigQueryError("invalid bootstrap day");
      const rows = await query("SELECT CAST(day AS STRING), status FROM " + state + " WHERE installation_id=@installation AND website_id=@website AND table_name=@table AND day>@bootstrap ORDER BY day", [...scope(table), param("bootstrap", "DATE", bootstrap)]);
      const seen = new Set();
      return rows.map(([day, status]) => {
        if (!validDay(day) || seen.has(day) || !["loaded","empty_confirmed","failed"].includes(status)) throw new BigQueryError("invalid or duplicate recovery checkpoint");
        seen.add(day);
        return { day, status };
      });
    },
    async partitionCount(table, day) {
      if (!validDay(day)) throw new BigQueryError("invalid partition day");
      const column = table === cfg.botVisitsTable ? "observed_at" : "occurred_at";
      const rows = await query("SELECT COUNT(*) FROM " + tableName(table) + " WHERE DATE(" + column + ")=@day", [param("day","DATE",day)]);
      if (rows.length !== 1 || rows[0].length !== 1 || rows[0][0] === null) throw new BigQueryError("invalid partition count result");
      const count = Number(rows[0][0]);
      if (!Number.isSafeInteger(count) || count < 0) throw new BigQueryError("invalid partition count");
      return count;
    },
    async save(table, day, status, count) {
      if (!validDay(day) || !["loaded","empty_confirmed","failed"].includes(status) ||
        (status === "failed" ? count !== null : !Number.isSafeInteger(count) || count < 0 || (status === "loaded" ? count === 0 : count !== 0))) throw new BigQueryError("invalid recovery checkpoint");
      await query("MERGE " + state + " T USING (SELECT @installation AS installation_id, @website AS website_id, @table AS table_name, @day AS day, @status AS status, @count AS row_count) S ON T.installation_id=S.installation_id AND T.website_id=S.website_id AND T.table_name=S.table_name AND T.day=S.day WHEN MATCHED AND (T.status='failed' OR S.status!='failed') THEN UPDATE SET status=S.status,row_count=S.row_count,updated_at=CURRENT_TIMESTAMP() WHEN NOT MATCHED THEN INSERT (installation_id,website_id,table_name,day,status,row_count,updated_at) VALUES (S.installation_id,S.website_id,S.table_name,S.day,S.status,S.row_count,CURRENT_TIMESTAMP())", [...scope(table), param("day","DATE",day), param("status","STRING",status), param("count","INT64",count)]);
    },
  };
}
