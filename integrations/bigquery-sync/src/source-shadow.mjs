// Daily aggregate-only source shadow export. No visitor identifiers.
import { FeedError } from "./feed.mjs";
export const SOURCE_SHADOW_SCHEMA = [
  {name:"day",type:"DATE",mode:"REQUIRED"},
  {name:"metric",type:"STRING",mode:"REQUIRED"},
  {name:"count",type:"INTEGER",mode:"REQUIRED"},
  {name:"synced_at",type:"TIMESTAMP",mode:"REQUIRED"},
];
// Mirrored from resolver SHADOW_METRICS; additive candidate counters are
// reserved for Part B, and remain aggregate-only.
export const SOURCE_SHADOW_METRICS = new Set([
  "observed",
  "ipapi_requests",
  "iplocate_requests",
  "ipapi_business",
  "ipapi_business_no_domain",
  "ipapi_isp",
  "ipapi_hosting",
  "ipapi_mobile",
  "ipapi_anonymous",
  "ipapi_none",
  "ipapi_error",
  "ipapi_timeout",
  "ipapi_quota",
  "ipapi_auth",
  "ipapi_disabled",
  "iplocate_business",
  "iplocate_business_no_domain",
  "iplocate_isp",
  "iplocate_hosting",
  "iplocate_mobile",
  "iplocate_anonymous",
  "iplocate_none",
  "iplocate_error",
  "iplocate_timeout",
  "iplocate_quota",
  "iplocate_auth",
  "iplocate_disabled",
  "ipnetdb_found",
  "ipnetdb_not_found",
  "ipnetdb_bogon",
  "ipnetdb_unavailable",
  "ipnetdb_disabled",
  "ipnetdb_corroborates",
  "hosting_range_matched",
  "enrich_resolved_business",
  "enrich_resolved_other",
  "enrich_no_domain",
  "enrich_error",
  "enrich_timeout",
  "enrich_not_called",
  "waterfall_high",
  "waterfall_medium",
  "waterfall_vetoed",
  "waterfall_conflict",
  "waterfall_inconclusive",
  "waterfall_no_data",
  "enrich_call_avoidable",
  "enrich_call_needed",
  "enrich_agrees",
  "enrich_disagrees",
  "prefilter_eligible",
  "prefilter_skipped",
  "prefilter_audit_selected",
  "prefilter_audit_called",
  "prefilter_audit_business",
  "veto_enrich_business",
  "dropped_overload",
  "dropped_duplicate",
  "candidate_recorded_high",
  "candidate_recorded_medium"
]);
const DAY=86400000;
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const valid=d=>typeof d==="string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && iso(Date.parse(d))===d;
const object=v=>v!==null && typeof v==="object" && !Array.isArray(v);
// Export the whole configured history (including current day, which is provisional).
// Never replace the destination with a partial range or on any source error.
export async function readSourceShadow(cfg,{fetch=globalThis.fetch,now=()=>new Date(),timeoutMs=15000}={}){
  const at=now();
  const today=iso(at.getTime());
  const start=cfg.sourceShadowStart;
  if(!valid(start)||start>today) throw new FeedError("invalid source shadow start");
  const rows=[];
  const end=Date.parse(today);
  const first=Date.parse(start);
  if((end-first)/DAY>3660) throw new FeedError("source shadow history exceeds supported range");
  let installation=null;
  for(let lo=first;lo<=end;lo+=31*DAY){
    const from=iso(lo),to=iso(Math.min(end,lo+30*DAY));
    const url=new URL(cfg.reportingUrl+"/v1/reporting/source-shadow");
    url.searchParams.set("from",from);url.searchParams.set("to",to);
    let res;
    try{res=await fetch(url,{headers:{authorization:"Bearer "+cfg.token,accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(timeoutMs)});}
    catch(e){throw new FeedError("source shadow request failed: "+(e?.name??"error"));}
    if(res.status!==200) throw new FeedError("source shadow answered HTTP "+res.status,res.status);
    const body=await res.json().catch(()=>null);
    if(!object(body)||body.version!=="1"||body.from!==from||body.to!==to||!object(body.scope)||body.scope.website_id!==cfg.websiteId||typeof body.scope.installation_id!=="string"||!body.scope.installation_id||!Array.isArray(body.days)) throw new FeedError("invalid source shadow response");
    if(installation===null) installation=body.scope.installation_id;
    if(installation!==body.scope.installation_id || (cfg.sourceShadowInstallation && installation!==cfg.sourceShadowInstallation)) throw new FeedError("source shadow installation mismatch");
    const seen=new Set();
    for(const d of body.days){
      if(!object(d)||!valid(d.date)||d.date<from||d.date>to||seen.has(d.date)||!object(d.metrics)) throw new FeedError("invalid source shadow day");
      seen.add(d.date);
      for(const [metric,count] of Object.entries(d.metrics)){
        if(!SOURCE_SHADOW_METRICS.has(metric)||!Number.isSafeInteger(count)||count<0) throw new FeedError("invalid source shadow metric");
        rows.push({day:d.date,metric,count,synced_at:at.toISOString()});
      }
    }
  }
  return rows;
}
