import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverDaily, recoveryDays, validDay } from "../src/recovery.mjs";
import { readConfig } from "../src/config.mjs";
import { ENV } from "./helpers.mjs";

const at = new Date("2026-12-17T10:00:00Z");
const bootstrap = "2026-12-11";
const cfg = { retentionDays: 30, recoveryMaxDays: 3 };

test("legacy is the default; checkpoint requires explicit verified settings", () => {
  assert.equal(readConfig(ENV).recoveryMode, "legacy");
  assert.throws(() => readConfig({ ...ENV, BQ_SYNC_RECOVERY_MODE: "checkpoint" }), /BOOTSTRAP/);
  const c = readConfig({ ...ENV, BQ_SYNC_RECOVERY_MODE: "checkpoint", BQ_BOT_BOOTSTRAP_DAY: bootstrap, BQ_EVENTS_BOOTSTRAP_DAY: bootstrap, BQ_SYNC_LOCK_BUCKET: "test-lock-bucket", IDR_INSTALLATION_ID: "test-installation", IDR_RETENTION_DAYS: "30" });
  assert.equal(c.retentionDays, 30);
  assert.equal(c.recoveryMaxDays, 3);
  assert.equal(validDay("2026-02-30"), false);
});

test("watermark does not cross a failed gap; completed later days are not reloaded", () => {
  assert.deepEqual(recoveryDays(at, bootstrap, [
    { day: "2026-12-12", status: "loaded" },
    { day: "2026-12-13", status: "empty_confirmed" },
    { day: "2026-12-14", status: "failed" },
    { day: "2026-12-15", status: "loaded" },
  ], 30), ["2026-12-14", "2026-12-16"]);
});
test("retention boundary and incomplete UTC days are protected", () => {
  assert.throws(() => recoveryDays(at, "2026-11-01", [], 30), /retention/);
  assert.throws(() => recoveryDays(at, "2026-12-18", [], 30), /future/);
  assert.deepEqual(recoveryDays(new Date("2026-12-17T00:10:00Z"), bootstrap, [], 30), []);
  assert.deepEqual(recoveryDays(at, "2026-12-16", [], 30), []);
});

function fixture({ failedDay, emptyDays = [], existing = {}, failLoadDay, mismatchDay } = {}) {
  const states = new Map();
  const counts = new Map(Object.entries(existing));
  const reads = [];
  const loads = [];
  const opts = {
    cfg, table: "bot_visits", bootstrap, now: () => at,
    store: {
      list: async () => Array.from(states, ([day, status]) => ({day,status})),
      partitionCount: async (_table, day) => counts.get(day) ?? 0,
      save: async (_table, day, status) => { states.set(day, status); },
    },
    read: async (_cfg, {from,to}) => {
      assert.equal(from,to);
      reads.push(from);
      if (from === failedDay) throw Error("unavailable");
      return emptyDays.includes(from) ? [] : [{ day: from }];
    },
    toRowsByDay: (items) => new Map(items.map(item => [item.day, [item]])),
    load: async (_cfg, _table, day, rows) => {
      if (day === failLoadDay) throw Error("load failed");
      loads.push(day);
      counts.set(day, day === mismatchDay ? 0 : rows.length);
    },
  };
  return { opts, states, counts, reads, loads };
}

test("long outage catches up across bounded runs, including empty days", async () => {
  const f = fixture({ emptyDays: ["2026-12-13"] });
  const a = await recoverDaily(f.opts);
  assert.equal(a.ok,true);
  assert.equal(a.remaining,2);
  assert.deepEqual(a.results.map(r => r.status), ["loaded","empty_confirmed","loaded"]);
  const b = await recoverDaily(f.opts);
  assert.equal(b.ok,true);
  assert.equal(b.remaining,0);
  assert.deepEqual(f.reads, ["2026-12-12","2026-12-13","2026-12-14","2026-12-15","2026-12-16"]);
  assert.equal((await recoverDaily(f.opts)).rows,0);
});

for (const [label, options] of [
  ["source failure", {failedDay:"2026-12-13"}],
  ["load failure", {failLoadDay:"2026-12-13"}],
  ["destination mismatch", {mismatchDay:"2026-12-13"}],
  ["empty source against populated history", {emptyDays:["2026-12-13"], existing:{"2026-12-13":5}}],
]) {
  test(label + " does not advance across the failed day", async () => {
    const f = fixture(options);
    const result = await recoverDaily(f.opts);
    assert.equal(result.ok,false);
    assert.equal(result.remaining,4); // failed day remains outstanding
    assert.equal(f.states.get("2026-12-12"),"loaded");
    assert.equal(f.states.get("2026-12-13"),"failed");
    assert.deepEqual(f.reads,["2026-12-12","2026-12-13"]);
    assert.equal(f.states.has("2026-12-14"),false);
    if (options.existing) assert.equal(f.counts.get("2026-12-13"),5);
  });
}
