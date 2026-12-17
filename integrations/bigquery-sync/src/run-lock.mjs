// Cloud Storage conditional object creation is the distributed exclusion gate.
import { randomUUID } from "node:crypto";
const API="https://storage.googleapis.com";
export async function acquireRunLock(cfg,token,{fetch=globalThis.fetch}={}){
  const key="idr-sync/"+cfg.project+"/"+cfg.dataset+".lock";
  const url=new URL(API+"/upload/storage/v1/b/"+encodeURIComponent(cfg.lockBucket)+"/o");
  url.searchParams.set("uploadType","media");
  url.searchParams.set("name",key);
  url.searchParams.set("ifGenerationMatch","0");
  const headers={authorization:"Bearer "+token};
  const response=await fetch(url,{method:"POST",headers:{...headers,"content-type":"application/json"},body:JSON.stringify({owner:randomUUID(),created_at:new Date().toISOString()}),signal:AbortSignal.timeout(10000)});
  if(response.status===412) return null;
  if(!response.ok) throw Error("run lock acquisition failed: HTTP "+response.status);
  const body=await response.json();
  if(typeof body.generation!=="string"||!/^\d+$/.test(body.generation)) throw Error("run lock generation missing");
  return async()=>{
    const release=new URL(API+"/storage/v1/b/"+encodeURIComponent(cfg.lockBucket)+"/o/"+encodeURIComponent(key));
    release.searchParams.set("ifGenerationMatch",body.generation);
    const res=await fetch(release,{method:"DELETE",headers,signal:AbortSignal.timeout(10000)});
    if(!res.ok) throw Error("run lock release failed: HTTP "+res.status);
  };
}
// No automatic expiry: a crashed writer may have submitted a BigQuery job
// that continues after its process dies. Operator must verify all writers
// and pending jobs have stopped before conditionally deleting a stale lock.
