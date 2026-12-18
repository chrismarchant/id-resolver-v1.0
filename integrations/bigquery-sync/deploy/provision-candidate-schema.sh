#!/usr/bin/env bash
# PRODUCTION PROVISIONING — explicit operator approval required.
# Additive schema update only; does not deploy, execute or truncate a table.
set -euo pipefail
: "${PROJECT:?verified data lake project}"
: "${BQ_LOCATION:?verified dataset location}"
: "${BQ_DATASET:?verified dataset}"
: "${BQ_TABLE:?verified existing company visits table}"
[[ "$PROJECT" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]
[[ "$BQ_LOCATION" =~ ^[A-Za-z0-9-]{2,40}$ ]]
[[ "$BQ_DATASET" =~ ^[A-Za-z_][A-Za-z0-9_]{0,1023}$ ]]
[[ "$BQ_TABLE" =~ ^[A-Za-z_][A-Za-z0-9_]{0,1023}$ ]]
bq show --format=prettyjson "$PROJECT:$BQ_DATASET.$BQ_TABLE"
bq query --project_id="$PROJECT" --location="$BQ_LOCATION" --nouse_legacy_sql --quiet "
ALTER TABLE \`${PROJECT}.${BQ_DATASET}.${BQ_TABLE}\`
ADD COLUMN IF NOT EXISTS confidence STRING OPTIONS(description='high or medium for waterfall candidates; null for confirmed observations');"
bq show --format=prettyjson "$PROJECT:$BQ_DATASET.$BQ_TABLE"
printf '%s\n' "Verify confidence is NULLABLE STRING, confirmed rows remain unchanged, and existing table layout matches the load configuration. No job update or activation performed."
