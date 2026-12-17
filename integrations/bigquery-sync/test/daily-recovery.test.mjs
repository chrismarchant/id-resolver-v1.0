import assert from "node:assert/strict";
import {test} from "node:test";
import {readDailyPages} from "../src/daily.mjs";
import {json,recordingFetch} from "./helpers.mjs";
const cfg={recoveryMode:"checkpoint",installationId:"installation-a",websiteId:"site-a",reportingUrl:"https://resolver.example.test",token:"test"};
const body=(next_cursor=null,installation_id="installation-a")=>({version:"1",scope:{installation_id,website_id:"site-a"},items:[],next_cursor});
const read=(fetch)=>readDailyPages(cfg,{path:"/v1/reporting/events",label:"events",parsePage:b=>b.items,from:"2026-12-16",to:"2026-12-16",fetch});
test("an empty complete HTTP 200 day is valid",async()=>assert.deepEqual(await read(recordingFetch(()=>json(200,body()))),[]));
test("a partial success HTTP 206 is not a complete day",async()=>assert.rejects(read(recordingFetch(()=>json(206,body()))),/HTTP 206/));
test("a different installation cannot advance the checkpoint",async()=>assert.rejects(read(recordingFetch(()=>json(200,body(null,"installation-b")))),/different installation/));
test("a repeated cursor fails rather than completing a partial day",async()=>{
  const fetch=recordingFetch(()=>json(200,body("same")));
  await assert.rejects(read(fetch),/repeated a cursor/);
  assert.equal(fetch.calls.length,2);
});
test("a later failed page invalidates the entire day",async()=>{
  const fetch=recordingFetch((_,n)=>n===1?json(200,body("next")):json(500,{}));
  await assert.rejects(read(fetch),/HTTP 500/);
});
