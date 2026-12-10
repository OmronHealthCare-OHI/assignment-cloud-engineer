#!/usr/bin/env bash
# End-to-end validation against LocalStack. Free-tier LocalStack cannot run
# API Gateway v2 or Cognito (pro services), so instead of curling the HTTP API
# this script invokes the deployed Lambda directly with synthetic API Gateway
# v2 events — the JWT claims are injected exactly where the API Gateway JWT
# authorizer would put them (requestContext.authorizer.jwt.claims.sub).
#
# Prerequisites:
#   npm run infra:up
#   (cd infrastructure && terraform apply -auto-approve \
#      -target=aws_dynamodb_table.measurements -target=aws_dynamodb_table.devices \
#      -target=aws_s3_bucket.audit_log -target=aws_s3_bucket_public_access_block.audit_log \
#      -target=aws_iam_role.lambda -target=aws_iam_role_policy.lambda \
#      -target=aws_lambda_function.measurements -target=aws_cloudwatch_log_group.measurements)
#   npm run build   # Lambda package is built from services/measurements/dist
#
# Usage: bash scripts/validate-local.sh
set -eu
# pipefail when the shell supports it (bash); plain sh just skips it
(set -o pipefail) 2>/dev/null || true

ENDPOINT="http://localhost:4566"
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
FUNCTION="ohi-tst-measurements"
DEVICES_TABLE="ohi-tst-measurements-devices"
SUB="dev-user-1" # stands in for the Cognito `sub` claim
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

aws_local() { aws "$@" --endpoint-url "$ENDPOINT"; }
step() { printf '\n=== %s ===\n' "$1"; }

invoke() { # invoke <method> <body-or-empty> <query-json-or-empty> <sub-or-empty>
  local method="$1" body="$2" query="$3" sub="$4"
  local event="$TMP/event.json"
  node -e "
    const sub = process.argv[1];
    const event = {
      rawPath: '/measurements',
      body: process.argv[2] || null,
      queryStringParameters: JSON.parse(process.argv[3] || '{}'),
      requestContext: { http: { method: process.argv[4] } },
    };
    if (sub) event.requestContext.authorizer = { jwt: { claims: { sub } } };
    require('fs').writeFileSync(process.argv[5], JSON.stringify(event));
  " "$sub" "$body" "$query" "$method" "$event"
  aws_local lambda invoke --function-name "$FUNCTION" --payload "file://$event" \
    --cli-binary-format raw-in-base64-out "$TMP/out.json" >/dev/null
  node -e "const r=require(process.argv[1]);console.log(r.statusCode, r.body)" "$TMP/out.json"
}

step "Register the BP device for the dummy user (devices table)"
aws_local dynamodb put-item --table-name "$DEVICES_TABLE" \
  --item "{\"pk\": {\"S\": \"$SUB\"}, \"sk\": {\"S\": \"HEM-7361T#BP-4F2A-009318\"}}"

step "POST original submission (expect 202)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure.json")" '{}' "$SUB"

step "POST same submission again — retried push (expect 202)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure.json")" '{}' "$SUB"

step "POST re-sync overlap (expect 202)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure-resync.json")" '{}' "$SUB"

step "POST without identity (expect 403)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure.json")" '{}' ""

step "POST from unregistered device (expect 403)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-body-mass.json")" '{}' "$SUB"

step "POST from a different serial, not yet registered (expect 403)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure-diff-serial.json")" '{}' "$SUB"

step "Register the second serial, then POST it (expect 202)"
aws_local dynamodb put-item --table-name "$DEVICES_TABLE" \
  --item "{\"pk\": {\"S\": \"$SUB\"}, \"sk\": {\"S\": \"HEM-7361T#BP-4F2A-999999\"}}"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure-diff-serial.json")" '{}' "$SUB"

step "POST fixture with an extra unknown value field (expect 202, dedupes to same items)"
invoke POST "$(cat "$ROOT/fixtures/app-submission-blood-pressure-new-value.json")" '{}' "$SUB"

step "GET blood_pressure full range (expect 200 + 6 unique items)"
invoke GET "" '{"type":"blood_pressure","from":"2026-08-25T00:00:00Z","to":"2026-08-27T00:00:00Z"}' "$SUB" | tee "$TMP/get.txt"
node -e "
const line = require('fs').readFileSync(process.argv[1],'utf8');
const [code, body] = line.split(' ');
const items = JSON.parse(body);
console.log('items:', items.length, '| takenAt:', items.map(m=>m.takenAt).join(' | '));
if (code !== '200' || items.length !== 6) { console.error('FAIL'); process.exit(1); }
console.log('PASS: 6 unique measurements (4 from first device + 2 from second; dedupe + multi-device OK)');
" "$TMP/get.txt"

step "GET with bad type (expect 400)"
invoke GET "" '{"type":"heart_rate","from":"2026-08-25T00:00:00Z","to":"2026-08-27T00:00:00Z"}' "$SUB"

step "GET without identity (expect 403)"
invoke GET "" '{"type":"blood_pressure","from":"2026-08-25T00:00:00Z","to":"2026-08-27T00:00:00Z"}' ""

echo
echo "Validation finished."
