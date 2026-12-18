import assert from "node:assert/strict";
import {test} from "node:test";
import {readSourceShadow} from "../src/source-shadow.mjs";
import {readConfig} from "../src/config.mjs";
import {ENV,json,recordingFetch} from "./helpers.mjs";
const now=()=>new Date("2026-12-17T23:00:00Z");
const cfg=readConfig({...ENV,BQ_SOURCE_SHADOW_MODE:"on",BQ_SOURCE_SHADOW_START:"2026-11-01",IDR_INSTALLATION_ID:"installation-test"});
function fixture(change=(body)=>body){
  return recordingFetch(({url})=>{
    const u=new URL(url);
    const from=u.searchParams.get("from"),to=u.searchParams.get("to");
    return json(200,change({version:"1",scope:{website_id:cfg.websiteId,installation_id:"installation-test"},from,to,days:[{date:from,metrics:{observed:10,prefilter_eligible:2}}]},from));
  });
}
test("source shadow defaults off and requires verified scope when enabled",()=>{
  assert.equal(readConfig(ENV).sourceShadowMode,"off");
  assert.throws(()=>readConfig({...ENV,BQ_SOURCE_SHADOW_MODE:"on"}),/START/);
  assert.throws(()=>readConfig({...ENV,BQ_SOURCE_SHADOW_MODE:"on",BQ_SOURCE_SHADOW_START:"2026-11-23"}),/INSTALLATION/);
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
