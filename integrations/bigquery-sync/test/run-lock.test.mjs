import assert from "node:assert/strict";
import {test} from "node:test";
import {acquireRunLock} from "../src/run-lock.mjs";
import {trackedJobFetch} from "../src/bigquery.mjs";
import {json,recordingFetch} from "./helpers.mjs";
const cfg={project:"test-project",dataset:"idr",lockBucket:"test-lock-bucket"};
const jobs="https://bigquery.googleapis.com/bigquery/v2/projects/test-project/jobs";
const submission={method:"POST",body:JSON.stringify({jobReference:{jobId:"job1"}})};
test("conditional lock creation and generation-specific deletion",async()=>{
  const fetch=recordingFetch(({init})=>init.method==="DELETE"?new Response(null,{status:204}):json(200,{generation:"123"}));
  const release=await acquireRunLock(cfg,"token",{fetch});
  assert.equal(new URL(fetch.calls[0].url).searchParams.get("ifGenerationMatch"),"0");
  await release();
  assert.equal(new URL(fetch.calls[1].url).searchParams.get("ifGenerationMatch"),"123");
});
test("overlapping execution cannot acquire the lock",async()=>{
  const fetch=recordingFetch(()=>json(412,{}));
  assert.equal(await acquireRunLock(cfg,"token",{fetch}),null);
  assert.equal(fetch.calls.length,1);
});
test("job tracking clears only terminal outcomes",async()=>{
  const pending=new Set();
  const fetch=trackedJobFetch(recordingFetch(({url})=>url===jobs?json(200,{}):json(200,{status:{state:"DONE",errorResult:{reason:"invalid"}}})),pending);
  await fetch(jobs,submission);
  assert.deepEqual([...pending],["job1"]);
  await fetch(jobs+"/job1");
  assert.equal(pending.size,0);
});
test("definitive rejection permits release but ambiguous submission does not",async()=>{
  for(const status of [400,403,409,500]){
    const pending=new Set();
    const fetch=trackedJobFetch(recordingFetch(()=>json(status,{})),pending);
    await fetch(jobs,submission);
    assert.equal(pending.size,[409,500].includes(status)?1:0);
  }
});
test("network failure during submission retains job identity",async()=>{
  const pending=new Set();
  const fetch=trackedJobFetch(async()=>{throw Error("network")},pending);
  await assert.rejects(fetch(jobs,submission));
  assert.deepEqual([...pending],["job1"]);
});
