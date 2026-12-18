# Part D commissioning (operator approval required)

Do not run the original setup-cloud-run.sh against an existing production job: it changes configuration and executes the job. The legacy-named recovery-preflight.sh is a production provisioning script, NOT a read-only preflight. Run it and the write commands below only after explicit approval.

## Preflight, separately for each installation

Set PROJECT to salescrusader-datalake or mcmillan-datalake. Set REGION=europe-west2, JOB=idr-bigquery-sync, BQ_DATASET=idr. Verify BQ_LOCATION from the dataset metadata (do not assume EU). Record the deployed image digest, existing environment, secret version references, scheduler, service account, task count, timeout and retry settings without disclosing secret values.

```sh
gcloud run jobs describe "$JOB" --project="$PROJECT" --region="$REGION" --format=yaml
bq show --format=prettyjson "$PROJECT:$BQ_DATASET"
```

Verify source installation ID, website ID and actual retention settings for both tables. Verify bootstrap dates independently; known irrecoverable outage intervals must be documented explicitly rather than marked empty or loaded. Do not infer them from MAX(timestamp). Set the bootstrap only after reconciling that history. Use the lower verified retention if bot and event retention differ.

Choose a dedicated lock bucket LOCK_BUCKET in this project, with no automatic lifecycle removal, retention hold or object versioning. ## Additive production provisioning (separate approval)

Run recovery-preflight.sh with PROJECT, BQ_LOCATION, BQ_DATASET, LOCK_BUCKET and explicitly approved LOCK_LOCATION set; neither location defaults to EU. The source_shadow_daily table must be unpartitioned and unclustered to match the whole-table WRITE_TRUNCATE load. Inspect existing metadata before B7 activation (`bq show --format=prettyjson "$PROJECT:$BQ_DATASET.source_shadow_daily"`). CREATE TABLE IF NOT EXISTS does not repair an existing incompatible table. If partitioning or clustering exists, keep B7 off and obtain separate approval for a data-preserving migration; never drop or truncate existing history as part of provisioning. Part D can proceed with B7 off. Inspect the bucket metadata; grant only object creation/deletion to the actual existing job service account, scoped to this bucket. The built-in roles below also include ancillary permissions; do not grant storage.admin or project-wide object permissions.

```sh
gcloud storage buckets add-iam-policy-binding "gs://$LOCK_BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectUser --project="$PROJECT"
```

ObjectUser suffices for creation/deletion. Prefer an organisation-approved custom role restricted to storage.objects.create and storage.objects.delete if available.

## Independent failed-execution alert

In Cloud Monitoring, create a metric-threshold alert for run.googleapis.com/job/completed_execution_count, monitored resource cloud_run_job, job_name=idr-bigquery-sync, location=europe-west2, metric label result=failed. Sum deltas over 5 minutes, trigger above zero, and route to a verified operations notification channel. Confirm metric/label descriptors and test notification before activation. This metric does not depend on resolver availability. Also create log-based alerts for jsonPayload.event=idr_bigquery_freshness AND jsonPayload.stale=true, and jsonPayload.event=idr_bigquery_run_lock AND jsonPayload.outcome=retained_ambiguous_jobs or busy. Scope all alerts to the specific project and job. Freshness warns about record age, not necessarily an ingestion outage.

## Build and deploy (separate approval)

Use an immutable reviewed commit and the existing source-based buildpack path. Checkout the reviewed full SHA, verify it, and build from integrations/bigquery-sync using Cloud Build buildpacks. Capture the resulting immutable Artifact Registry image digest, not a mutable tag. Confirm builder, repository and build permissions with the operator; the integration has no Dockerfile. Before any update, pause the existing scheduler and confirm no executions or BigQuery jobs for this writer are outstanding. Do not overlap old and new writers.

```sh
gcloud builds submit integrations/bigquery-sync --project="$PROJECT" --region="$REGION" --pack="image=$IMAGE_TAG"
gcloud run jobs update "$JOB" --project="$PROJECT" --region="$REGION" --image="$IMAGE_DIGEST" --update-env-vars=BQ_SYNC_RECOVERY_MODE=legacy,BQ_SOURCE_SHADOW_MODE=off
```

Verify actual image digest, secret references and existing variables. This is a legacy-mode smoke deployment, not activation. Do not use --set-env-vars or --set-secrets. Activation is separate:

```sh
gcloud run jobs update "$JOB" --project="$PROJECT" --region="$REGION" --update-env-vars="BQ_SYNC_RECOVERY_MODE=checkpoint,BQ_SYNC_LOCK_BUCKET=$LOCK_BUCKET,IDR_INSTALLATION_ID=$INSTALLATION,BQ_BOT_BOOTSTRAP_DAY=$BOT_BOOTSTRAP,BQ_EVENTS_BOOTSTRAP_DAY=$EVENT_BOOTSTRAP,IDR_RETENTION_DAYS=$RETENTION,BQ_RECOVERY_MAX_DAYS=3"
gcloud run jobs execute "$JOB" --project="$PROJECT" --region="$REGION" --wait
```

Verify each table independently, checkpoint counts, summary logs, lock release and notification delivery. Commission SalesCrusader first; repeat only after successful verification in McMillan. Source-shadow publication requires an additional explicit activation (and checkpoint mode):

```sh
gcloud run jobs update "$JOB" --project="$PROJECT" --region="$REGION" --update-env-vars="BQ_SOURCE_SHADOW_MODE=on,BQ_SOURCE_SHADOW_START=$SHADOW_START"
gcloud run jobs execute "$JOB" --project="$PROJECT" --region="$REGION" --wait
```

Verify the actual source history start (previously reported as 2026-11-23 for SalesCrusader and 2026-12-17 for McMillan). Compare all source aggregate counters to the destination, including earlier days, and treat today as provisional. Resume scheduler only after successful verification. If B7 is not authorised, leave it off.

## Rollback and abandoned lock

Pause scheduler, confirm all executions have terminated, reconcile any BigQuery jobs submitted by this writer (including jobs whose submit response was lost). If the lock remains, inspect its generation; remove only with a generation-match precondition after confirming no writes can still complete. Never configure automatic lock expiry. Restore previous image digest and BQ_SYNC_RECOVERY_MODE=legacy,BQ_SOURCE_SHADOW_MODE=off with --update-env-vars, preserving secret references. Keep checkpoints for investigation. Resume only after verification. Do not run the legacy job while a checkpoint writer or ambiguous BigQuery job remains active.

## Known limitations

No independent source-count endpoint: complete successful pagination and destination count checks cannot prove completeness against upstream data loss. Actual BigQuery and Cloud Storage integration is not established by mocked tests. Late arrivals after a completed checkpoint are not automatically reloaded; the current contract assumes the 15-minute settling interval covers accepted late arrivals. A crash or ambiguous submission can require operator reconciliation. Bucket/IAM and monitoring provisioning, image deployment, activation and rollback all require explicit approval.

## Future Part B candidate schema (separate approval)

Before deploying a candidate-aware synchronisation image, even with candidate recording off, inspect the existing company-visits table and run `bash integrations/bigquery-sync/deploy/provision-candidate-schema.sh` with verified PROJECT, BQ_LOCATION, BQ_DATASET and BQ_TABLE. This is additive production provisioning, not read-only inspection. Verify the nullable STRING confidence field and unchanged confirmed row counts. Verify the table has no partitioning or clustering incompatible with whole-table replacement. Do not run the original setup script against production. A successful schema update does not authorise deployment or recording. Confirm all downstream consumers accept waterfall rows separately before activation. Preserve the added nullable column on rollback.
