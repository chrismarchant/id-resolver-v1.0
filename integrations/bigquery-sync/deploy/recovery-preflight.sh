#!/usr/bin/env bash
# PRODUCTION PROVISIONING — explicit operator approval required.
# Despite the legacy filename, this is NOT a read-only preflight.
# Creates additive BigQuery tables and a Cloud Storage lock bucket.
# Does not deploy, execute, alter variables or rotate keys.
set -euo pipefail
: "${PROJECT:?verified data lake project}"
: "${BQ_LOCATION:?verified BigQuery dataset location}"
: "${BQ_DATASET:=idr}"
: "${LOCK_BUCKET:?globally unique dedicated lock bucket}"
: "${LOCK_LOCATION:?explicitly approved lock bucket location}"
[[ "$PROJECT" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]
[[ "$BQ_DATASET" =~ ^[A-Za-z_][A-Za-z0-9_]{0,1023}$ ]]
[[ "$LOCK_BUCKET" =~ ^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$ ]]
SA="idr-bigquery-sync@$PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" --project="$PROJECT" >/dev/null
bq query --project_id="$PROJECT" --location="$BQ_LOCATION" --nouse_legacy_sql --quiet "
CREATE TABLE IF NOT EXISTS \`${PROJECT}.${BQ_DATASET}.sync_daily_state\` (
installation_id STRING NOT NULL, website_id STRING NOT NULL, table_name STRING NOT NULL,
day DATE NOT NULL, status STRING NOT NULL, row_count INT64, updated_at TIMESTAMP NOT NULL)
CLUSTER BY installation_id, website_id, table_name;
CREATE TABLE IF NOT EXISTS \`${PROJECT}.${BQ_DATASET}.source_shadow_daily\` (
 day DATE NOT NULL, metric STRING NOT NULL, count INT64 NOT NULL, synced_at TIMESTAMP NOT NULL);"
# A new bucket must have no lifecycle deletion, retention policy or versioning
# that interferes with lock release. Reusing an existing bucket requires review.
if ! gcloud storage buckets describe "gs://$LOCK_BUCKET" --project="$PROJECT" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$LOCK_BUCKET" --project="$PROJECT" --location="$LOCK_LOCATION" --uniform-bucket-level-access --public-access-prevention
fi
# Verify ownership, uniform access and absence of lifecycle rules before IAM.
gcloud storage buckets describe "gs://$LOCK_BUCKET" --project="$PROJECT" --format=json
printf '%s\n' "Inspect bucket ownership, lifecycle, retention, soft-delete and access settings before granting the job service account access."
printf '%s\n' "No IAM grant, job update, or activation performed."
