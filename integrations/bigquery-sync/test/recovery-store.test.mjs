import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecoveryStore } from "../src/recovery-store.mjs";
import { readConfig } from "../src/config.mjs";
import { ENV, json, recordingFetch } from "./helpers.mjs";

function fixture(results) {
  const cfg={...readConfig(ENV),installationId:"test-installation"};
  const queries=[];
  const fetch=recordingFetch(({url,init})=>{
    if(url.endsWith("/jobs")) { queries.push(JSON.parse(init.body).configuration.query); return json(200,{}); }
    if(url.includes("/queries/")) return json(200,results.shift());
    if(url.includes("/jobs/")) return json(200,{status:{state:"DONE"}});
    throw Error("unexpected request");
  });
  return {store:createRecoveryStore(cfg,"test-access",{fetch,pollMs:0,sleep:async()=>{}}),queries,fetch};
}
const result=(rows)=>({jobComplete:true,rows:rows.map(row=>({f:row.map(v=>({v}))}))});

test("checkpoint adapter binds scope and validates stored days",async()=>{
  const f=fixture([result([["2026-12-12","loaded"],["2026-12-13","empty_confirmed"]])]);
  assert.deepEqual(await f.store.list("bot_visits","2026-12-11"),[{day:"2026-12-12",status:"loaded"},{day:"2026-12-13",status:"empty_confirmed"}]);
  const q=f.queries[0];
  assert.equal(q.parameterMode,"NAMED");
  assert.equal(q.queryParameters.find(p=>p.name==="installation").parameterValue.value,"test-installation");
  assert.equal(q.queryParameters.find(p=>p.name==="table").parameterValue.value,"bot_visits");
  assert.equal(q.queryParameters.find(p=>p.name==="bootstrap").parameterValue.value,"2026-12-11");
  await assert.rejects(f.store.list("unsafe;table","2026-12-11"),/invalid recovery table/);
});

test("checkpoint adapter refuses duplicate and paginated results",async()=>{
  const f=fixture([result([["2026-12-12","loaded"],["2026-12-12","failed"]]),{...result([]),pageToken:"next"}]);
  await assert.rejects(f.store.list("bot_visits","2026-12-11"),/duplicate/);
  await assert.rejects(f.store.list("bot_visits","2026-12-11"),/incomplete/);
});

test("partition counts require exactly one valid numeric value",async()=>{
  const f=fixture([result([["358"]]),result([[null]]),result([])]);
  assert.equal(await f.store.partitionCount("bot_visits","2026-12-12"),358);
  await assert.rejects(f.store.partitionCount("browser_events","2026-12-12"),/invalid/);
  await assert.rejects(f.store.partitionCount("bot_visits","2026-12-12"),/invalid/);
  assert.match(f.queries[0].query,/DATE\(observed_at\)/);
  assert.match(f.queries[1].query,/DATE\(occurred_at\)/);
});

test("checkpoint writes distinguish empty, loaded and failed without regressing success",async()=>{
  const f=fixture([result([]),result([])]);
  await f.store.save("bot_visits","2026-12-12","empty_confirmed",0);
  await f.store.save("bot_visits","2026-12-13","failed",null);
  assert.match(f.queries[0].query,/T.status='failed' OR S.status!='failed'/);
  await assert.rejects(f.store.save("bot_visits","2026-12-12","loaded",0),/invalid/);
  await assert.rejects(f.store.save("bot_visits","2026-12-12","empty_confirmed",1),/invalid/);
});

test("freshness reports missing and stale records without interpreting traffic volume",async()=>{
  const f=fixture([result([[null]]),result([["93601"]]),result([["93600"]])]);
  const at=new Date("2026-12-17T00:00:00Z");
  assert.deepEqual(await f.store.freshness("bot_visits",at),{ageSeconds:null,stale:true});
  assert.deepEqual(await f.store.freshness("bot_visits",at),{ageSeconds:93601,stale:true});
  assert.deepEqual(await f.store.freshness("bot_visits",at),{ageSeconds:93600,stale:false});
});
