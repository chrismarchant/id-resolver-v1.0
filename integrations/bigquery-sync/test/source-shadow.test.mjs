import assert from "node:assert/strict";
import {test} from "node:test";
import {readSourceShadow, verifyShadowHistory, readPublishedShadow} from "../src/source-shadow.mjs";
import {readConfig} from "../src/config.mjs";
import {ENV,json,recordingFetch} from "./helpers.mjs";
const now=()=>new Date("2026-12-17T23:00:00Z");
const RECOVERY={BQ_SYNC_RECOVERY_MODE:"checkpoint",BQ_SYNC_LOCK_BUCKET:"test-lock-bucket",BQ_BOT_BOOTSTRAP_DAY:"2026-11-01",BQ_EVENTS_BOOTSTRAP_DAY:"2026-11-01",IDR_RETENTION_DAYS:"30",IDR_INSTALLATION_ID:"installation-test"};
const cfg=readConfig({...ENV,...RECOVERY,BQ_SOURCE_SHADOW_MODE:"on",BQ_SOURCE_SHADOW_START:"2026-11-01",IDR_INSTALLATION_ID:"installation-test"});
function fixture(change=(body)=>body){
  return recordingFetch(({url})=>{
    const u=new URL(url);
    const from=u.searchParams.get("from"),to=u.searchParams.get("to");
    return json(200,change({version:"1",scope:{website_id:cfg.websiteId,installation_id:"installation-test"},from,to,days:[{date:from,metrics:{observed:10,prefilter_eligible:2}}]},from));
  });
}
test("source shadow defaults off and requires verified scope when enabled",()=>{
  assert.equal(readConfig(ENV).sourceShadowMode,"off");
  assert.throws(()=>readConfig({...ENV,...RECOVERY,BQ_SOURCE_SHADOW_MODE:"on"}),/START/);
  assert.throws(()=>readConfig({...ENV,...RECOVERY,IDR_INSTALLATION_ID:"",BQ_SOURCE_SHADOW_MODE:"on",BQ_SOURCE_SHADOW_START:"2026-11-23"}),/INSTALLATION/);
});
test("reads inclusive 31-day ranges and maps daily sparse counts",async()=>{
  const fetch=fixture();
  const rows=await readSourceShadow(cfg,{fetch,now});
  assert.deepEqual(fetch.calls.map(c=>{const u=new URL(c.url);return [u.searchParams.get("from"),u.searchParams.get("to")];}),[["2026-11-01","2026-12-01"],["2026-12-02","2026-12-17"]]);
  assert.equal(rows.length,4);
  assert.deepEqual(rows[0],{day:"2026-11-01",metric:"observed",count:10,synced_at:now().toISOString()});
});
for(const [label,mutate] of [
  ["wrong installation",b=>({...b,scope:{...b.scope,installation_id:"wrong"}})],
  ["wrong website",b=>({...b,scope:{...b.scope,website_id:"wrong"}})],
  ["range mismatch",b=>({...b,to:"2026-01-01"})],
  ["duplicate day",b=>({...b,days:[...b.days,...b.days]})],
  ["negative count",b=>({...b,days:[{date:b.from,metrics:{observed:-1}}]})],
  ["unknown well-formed metric",b=>({...b,days:[{date:b.from,metrics:{unknown_metric:1}}]})],
  ["unexpected metric syntax",b=>({...b,days:[{date:b.from,metrics:{"private field":1}}]})],
]){
  test("rejects "+label,async()=>{await assert.rejects(readSourceShadow(cfg,{fetch:fixture(mutate),now}));});
}
test("fails the entire read if a later range fails",async()=>{
  const f=fixture((b,from)=>from==="2026-12-02"?{...b,version:"invalid"}:b);
  await assert.rejects(readSourceShadow(cfg,{fetch:f,now}));
  assert.equal(f.calls.length,2);
});

test("export requires shared checkpoint lock",()=>{
 assert.throws(()=>readConfig({...ENV,BQ_SOURCE_SHADOW_MODE:"on",BQ_SOURCE_SHADOW_START:"2026-11-23",IDR_INSTALLATION_ID:"installation-test"}),/checkpoint/);
});
const counter=(count,metric="observed",day="2026-11-23")=>({day,metric,count});
test("historical publication rejects decreasing, missing and duplicate counters",()=>{
 const prior=[counter(100)];
 assert.doesNotThrow(()=>verifyShadowHistory(prior,[counter(100),counter(2,"prefilter_eligible")]));
 assert.doesNotThrow(()=>verifyShadowHistory(prior,[counter(101)]));
 assert.throws(()=>verifyShadowHistory(prior,[counter(99)]),/regressed/);
 assert.throws(()=>verifyShadowHistory(prior,[]),/regressed/);
 assert.throws(()=>verifyShadowHistory(prior,[counter(101),counter(102)]),/duplicate/);
 assert.throws(()=>verifyShadowHistory([counter(100),counter(100)],[counter(100)]),/duplicate/);
});
test("published history reads every BigQuery result page",async()=>{
 const fetch=recordingFetch(({url})=>{
  if(url.endsWith("/jobs"))return json(200,{});
  if(url.includes("/jobs/"))return json(200,{status:{state:"DONE"}});
  if(url.includes("/queries/")){
   const next=new URL(url).searchParams.get("pageToken");
   return json(200,{jobComplete:true,rows:[{f:[{v:"2026-11-23"},{v:next?"prefilter_eligible":"observed"},{v:next?"2":"100"}]}],...(next?{}:{pageToken:"next"})});
  }
  throw Error("unexpected request");
 });
 const rows=await readPublishedShadow(cfg,"token",{fetch,pollMs:0,sleep:async()=>{}});
 assert.deepEqual(rows,[counter(100),counter(2,"prefilter_eligible")]);
});
