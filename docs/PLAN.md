# PLAN.md — Measurements Service

The plan for the OMRON Cloud Engineer assignment, now restructured **as-built**:
what was designed, what was implemented and verified, what remains. Originally
this was a pre-code map; sections now record the shipped design and the
evidence behind it.

## 1. Summary of the assignment

- **What:** a lightweight measurements service. Devices (BP monitors, scales)
  sync to the mobile app over Bluetooth; the app normalizes and POSTs
  submissions to us; we store them and serve them back.
- **Given perimeter** (`openapi.yaml`, not redesigned):
  - `POST /measurements` — body is a `MeasurementSubmission`: one device
    (`model`, `serialNumber`) plus 1..n measurements, each either
    `blood_pressure` (systolic/diastolic/pulse, optional irregular heartbeat)
    or `body_mass` (grams, optional impedance, 0 = failed). Returns 202/400.
  - `GET /measurements?type={blood_pressure|body_mass}&from=&to=` — returns an
    array of `Measurement`. The retrieval `Measurement` shape was ours to
    design and has been written back into `openapi.yaml`.
- **Given storage:** DynamoDB; the `aws_dynamodb_table` resources in
  `infrastructure/measurement-storage.tf` are the required design artifact.
- **The hard requirement:** submissions carry no identifier and can arrive
  more than once (retries, device re-syncs). Idempotency is a defended design
  decision (§2.2).
- **Constraints:** 2–4 h time box, protect the data model; `npm test`,
  `npm run lint`, `npm run build` stay green; scope is ingest + retrieve for
  the two types.
- **Deliverables:** (1) architecture diagram + rationale, (2) table design +
  duplicates position, (3) TypeScript implementation, (4) AI-usage report,
  (5) second-team reuse notes — written up in README.md (§6).

## 2. Architecture as built

### 2.1 Compute & flow

**API Gateway (HTTP API, JWT authorizer) → one Lambda (Node.js 22) →
DynamoDB, single region, no queues.** Ingest + retrieve only, 202-accept
semantics, on-demand billing everywhere; the whole service is a thin
`src/entry/` adapter calling transport-unaware `src/core/`. SQS/EventBridge
would add moving parts for no benefit at this scope.

```
Mobile app ──POST /measurements──▶ API Gateway ──▶ Lambda (entry/lambda.ts)
   (Cognito JWT)                       │ JWT authorizer      │ calls
                                       ▼                     ▼
                                              core/ (validate, ownership, dedupe)
                                                          │
                                              DynamoDB: devices + measurements
                                                          ▲
Mobile app ──GET /measurements?type&from&to── API Gateway ──┘ (same Lambda)
```

**One Lambda now, structured to split later.** `src/entry/` is laid out so
splitting into two Lambdas is a file move, not a rewrite:

```
src/entry/
├── lambda.ts        # single handler: routes POST vs GET, maps errors → 202/200/400/403/404/500
├── post/handler.ts  # ingest path (→ own Lambda later)
├── get/handler.ts   # retrieval path (→ own Lambda later)
└── shared/          # http types, IdentityVerifier port, composition root (buildService)
```

**Two tables, not one, not three** (`infrastructure/measurement-storage.tf`,
both `PAY_PER_REQUEST`, both `pk`/`sk`, names from `module.label`):

- `…-measurements` — one item per measurement (§2.2). The required artifact.
- `…-devices` — the user→device registry: pk `appId`, sk `deviceId`
  (`model#serialNumber`). Serves both the ingest ownership check and
  retrieval scoping. Written by the (out-of-scope) pairing flow; we only read.

Splitting the `measurements` table **by measurement type for scale** was also
considered and rejected as premature over-complication: both types share the
identical access pattern (per-appId, per-type, time-ranged), so separate tables
would duplicate the key scheme and add a routing branch for zero gain until a
type actually hits a throughput ceiling — and at that point a GSI or a split is
an additive change, not a redesign.

A third table for archive/GDPR cleaning was considered and rejected: PII is
pushed elsewhere by design, no retention requirement in scope — revisit when
a real deletion requirement appears.

### 2.1b Audit logging — dump to S3

- **What:** an audit trail of ingest events (one JSON object per accepted
  submission), written to S3 under a date-partitioned prefix
  (`audit/submissions/yyyy-mm-dd/<appId>/<uuid>.json`).
- **Why S3 is fine here (unlike §2.1a):** logging is fire-and-forget — it has
  no read-your-writes requirement, so it doesn't suffer the 15-min-latency
  problem that killed S3 buffering for measurements. Direct `PutObject` per
  submission is enough at this volume; Kinesis Firehose is the upgrade path
  if log volume ever matters.
- **What goes in the log — metadata only:** timestamp, `appId`, `deviceId`,
  measurement count, content hashes. **No measurement values, no serial
  numbers** (§4: nothing sensitive in logs). The content hashes make the log
  useful for dedupe forensics without holding health data.
- **Shape:** an `AuditLog` port in `core/` (like `IdentityVerifier` /
  `DeviceRegistry`) with an `S3AuditLog` implementation and a no-op stub when
  no bucket is configured (`AUDIT_LOG_BUCKET` env, unset in local dev/tests).
  The POST handler records after a successful store and never fails the
  request if logging fails. Needs `@aws-sdk/client-s3` added to the service
  workspace.

### 2.1a Scale position (thousands of requests/sec)

- **Direct synchronous writes to DynamoDB; no S3 buffering layer.** On-demand
  tables absorb thousands of writes/sec; PK is `appId` so there is no hot
  partition at realistic user counts. DynamoDB-over-Postgres is the right
  call precisely because the bottleneck is raw write throughput.
- **S3-then-batch-every-15-min considered and rejected:** it breaks
  read-your-writes (a fresh reading invisible to GET for up to 15 min — bad
  UX for a health app) and adds a second Lambda plus retry semantics to solve
  a capacity problem that doesn't exist here. Kinesis Firehose → S3 → batch
  loader is the AWS-native version, kept as the scaling seam if we ever need
  an immutable ingest log.
- **Compute at that rate is a non-issue:** Lambdas are stateless and
  short-lived; knobs are concurrency limits and API Gateway throttling
  (10k rps default). The DB is the only shared chokepoint, and it scales.

### 2.2 Data model & duplicates position (the defended core)

- **PK:** `appId` (from the verified JWT) — retrieval is scoped to the
  caller in a single partition query.
- **SK:** `type#takenAtUtc#deviceId#contentHash` — e.g.
  `blood_pressure#2026-08-25T19:18:03.000Z#HEM-7361T#BP-4F2A-009318#9f2c…`.
  `type#takenAt` first makes `GET ?type&from&to` one `Query`:
  `sk BETWEEN "<type>#<from>" AND "<type>#<to>…"`. `takenAt` is normalized to
  UTC ISO for lexicographic ordering; the original device-local string is kept
  as an attribute. **No GSI** — the only access pattern is per-appId
  per-type range.
- **Top-level columns:** every item also carries `device`, `deviceId`
  (`model#serialNumber`) and `type` as plain attributes (non-key, so no
  Terraform attribute declarations needed) — queryable/filterable without
  parsing the sk. The sk keeps its `type#takenAtUtc#…` prefix on purpose:
  a pure-hash sk would break the range query on the sort key and force a GSI
  or scan filters — premature at this scale.
- **Duplicates:** content-addressed idempotency with the hash **in the key**.
  `contentHash` = sha256 (truncated) of the canonicalized measurement
  (`type + takenAtUtc + values`, optional fields normalized: absent
  `irregular_heartbeat` ≡ `false`, absent `impedance_ohm` ≡ `0`). Consequences:
  - Retried push / re-sync overlap → same SK → the put overwrites the item
    with identical data → **idempotent by construction: one write per
    measurement, zero reads**.
  - Same `takenAt`, different values → different hash → distinct items; the
    timestamp-collision edge is designed away, not accepted.
  - **Read-before-write (SELECT-then-PUT) rejected:** doubles DB cost and
    races (two concurrent copies both pass the check). The write is the
    atomic dedupe point.
- **Bulk ingest:** dedupe identical items within the incoming submission in
  memory (required anyway — `BatchWriteItem` rejects duplicate keys in one
  batch), then `BatchWriteItem` in chunks of 25. No separate hash column —
  the SK hash already carries the dedupe.
- **Cost sanity check (on-demand):** an item is a few hundred bytes → ~1 WCU
  per write (~$1.25/M writes); a 3-measurement fixture ingests for ~$0.000004.
  Key-based dedupe is free; the choice is defended on atomicity, not price.

### 2.3 Retrieval shape + pagination

`Measurement` in `openapi.yaml` is now the canonical stored item — `device`,
`type`, `takenAt` (original offset preserved), `values` (oneOf per type) —
mirroring the submission shape minus batching.

**Pagination is designed but deferred** (given query params stay untouched):
later add optional `limit` (default 10, cap ~100) + opaque `cursor`, response
envelope `{ items, nextCursor }`. The repository already pages with
`Limit`/`ExclusiveStartKey`/`LastEvaluatedKey`, so enabling it is an
entry-layer + spec change only — no data-model change.

### 2.4 Code layout as built

- `src/core/submission.ts` — given ingest types, untouched.
- `src/core/measurement.ts` — canonical `Measurement` read type.
- `src/core/keys.ts` — `deviceId`, canonicalization, `contentHash`, key/range builders.
- `src/core/validation.ts` — `validateSubmission` + `ValidationError` (400 rules).
- `src/core/measurement-repository.ts` — `DynamoDbMeasurementRepository`
  (bulk idempotent write, paged range query), user-scoped signatures.
- `src/core/device-registry.ts` — `DeviceRegistry` port + DynamoDB impl.
- `src/entry/` — see §2.1; auth behind ports, swappable (§4.3).

## 3. Alternatives considered

- **Per-type tables** (`measurements_blood_pressure` / `measurements_body_mass`):
  rejected — identical access pattern for both types, a new type would mean a
  new table + migration + code branch, and duplicates would still exist within
  each table. One table: a new type is just a new SK prefix.
- **S3 buffering + 15-min batch loader:** rejected — see §2.1a.
- **Read-before-write dedupe:** rejected — see §2.2.
- **Archive/GDPR third table:** rejected for now — see §2.1.
- **Pagination in the given perimeter:** deferred, not rejected — see §2.3.

## 4. Security & access control

Layered; no API keys on devices; serials are identifiers, never credentials.

**Naming note:** the caller key is called `appId` everywhere — it is the
opaque JWT `sub` (a UUID), deliberately *not* a name, email, or any PII, and
nothing in the data model should invite storing one.

1. **Authentication — Cognito user pool JWT**, validated by the API Gateway
   JWT authorizer; every request attributable to a user (`sub` claim). The
   real security boundary.
2. **Device registry** (`devices` table) — user → `model#serialNumber` pairs.
3. **Ownership check on both operations:** POST verifies the submission's
   device is registered to the caller (403 otherwise) before storing; GET is
   scoped to the caller's partition by the pk. The model:serial match is a
   sanity/abuse filter whose strength comes from the user binding — a serial
   alone is spoofable and is never treated as a credential.
4. **Abuse control at the edge:** API Gateway throttling + WAF rate limits
   (on-demand billing means spam costs money).
5. **Basics:** TLS only, DynamoDB encryption at rest, no measurement values or
   serials in logs.

### 4.3 Auth is swappable / revocable

Auth lives behind ports in `entry/shared/` — `IdentityVerifier` (event →
`appId`) and `DeviceRegistry` (appId + deviceId → boolean) — with Cognito +
the devices table as the default wiring. `AUTH_MODE=off` selects permissive
stubs, so revoking or replacing the auth system is a config/wiring change, not
a code change; core and the table design depend only on "caller identity +
their registered devices" and survive any swap.

## 5. Verification & evidence

- `npm test` — **35 tests green**: repository on in-process dynalite (round-trip,
  retried push, both re-sync overlaps, same-timestamp-different-values,
  user/type isolation, device registry), submission validation, entry handler
  with in-memory fakes (202/400/403/404, POST→GET round-trip).
- `npm run lint` — 0 warnings/errors. `npm run build` — tsc clean.
- Terraform: `init -backend=false`, `fmt`, `validate`, `plan` (2 to add).
- **LocalStack (Docker) end-to-end:** `terraform apply` created both tables;
  a smoke run of the compiled repository against `http://localhost:4566`
  stored the BP fixture + retry + resync and retrieved exactly **4 unique
  measurements**; a second user's partition returned 0.
- **`docs/validate-local.sh`** (no pre-existing script found): deploys the
  stack to LocalStack, registers a dummy device for a dummy user, then invokes
  the deployed Lambda with synthetic API Gateway v2 events (free-tier
  LocalStack has no apigatewayv2/cognito-idp, so JWT claims are injected where
  the authorizer would put them). Verified live: POST → 202, retried POST →
  202, re-sync POST → 202, GET → 200 with **4 unique** measurements, no
  identity → 403, unregistered device → 403, bad type → 400.

### 5.1 Feedback into first pass

Lessons from the first development pass, to carry into the next one:

- **Fixture semantics were counterintuitive:** the base BP submission has 2
  readings and the *resync* has 3 (one overlapping); same for body mass
  (1 → 2). Always read fixtures by content, not filename — a test initially
  asserted the wrong counts and had to be corrected against the real data.
- **`BatchWriteItem` rejects duplicate keys within one batch** — in-memory
  dedupe of a submission isn't optional polish, it's required.
- **Dynalite quirks:** table names must be ≥3 chars, and the docker healthcheck
  for LocalStack reports "unhealthy" even while the service answers — trust
  `curl /_localstack/health`, not the docker status label.
- **TS strictness bites in validation code:** `noUncheckedIndexedAccess` and
  unknown-narrowing need explicit guards (`isFiniteNumber` helper), and problem
  counting in validators must be relative to the current item, not global.
- **The key-hash design paid off immediately:** dedupe needed zero extra
  reads, and the same-timestamp collision test passed without any special
  casing.
- **Lambda handler signature bug:** `handler(event, service = buildService())`
  silently received the Lambda *context* as `service`. Fix: exported
  `handler(event)` builds the service; tests inject via `route(event, svc)`.
- **ESM Lambda packaging:** the zip is built from `dist/` alone, so the build
  now emits `dist/package.json` with `{"type":"module"}` (emit-manifest.mjs),
  or the runtime fails with "Unexpected token 'export'".
- **LocalStack free-tier limits:** apigatewayv2 and cognito-idp return 501
  (pro only) — validate the HTTP layer by direct Lambda invocation; S3 needs
  `s3_use_path_style`; Lambda containers need the docker.sock mount and
  `host.docker.internal` (`extra_hosts`) to reach LocalStack
  (`DYNAMODB_ENDPOINT` env, omitted in real AWS).

## 6. Status — all queued items done

1. ~~Audit logging to S3~~ **done:** `core/audit-log.ts` (`AuditLog` port,
   `S3AuditLog`, `NoopAuditLog` behind `AUDIT_LOG_BUCKET`), wired fire-and-forget
   into the POST handler; metadata only (no values, no serials); `@aws-sdk/client-s3`
   added; test asserts no sensitive fields are logged.
2. ~~README.md deliverables~~ **done:** README.md written (diagram, table design +
   duplicates position, AI usage → docs/ai-usage.txt, second-team notes).
3. ~~Bonus Terraform~~ **done** (auth/http-api/compute/audit-log .tf), plus the
   **`lambda-write` / `lambda-read` IAM role split** (user feedback) in compute.tf.
4. ~~openapi 403~~ **done** on POST.
5. **Code layout consolidated** (user feedback): `entry/shared/` merged into
   `core/`; `entry/` = `lambda.ts` + `post/` + `get/`. `userId` → `appId` renamed
   across code and docs.
6. **Deferred:** pagination (`limit`/`cursor`), far-future `takenAt` rejection.
7. ~~CloudWatch alarms~~ **done:** `infrastructure/monitoring.tf` — SNS topic +
   alarms on Lambda Errors/Throttles/Duration-p99, API Gateway 5XXError,
   DynamoDB ThrottledRequests (both tables), S3 5xxErrors on the audit bucket.

## 7. Future considerations at scale (~10M hits/day ≈ 115 rps avg)

Verdict: the design holds at this volume — API Gateway (10k rps), Lambda
concurrency, and on-demand DynamoDB (~115 WCU avg, no hot partition thanks to
the `appId` PK) all have comfortable headroom, and total cost is tens of
dollars/day. The first things that *would* change, in order:

1. **Pagination on GET becomes a correctness feature, not a nicety.** An
   unbounded range over a heavy user's history hits the Lambda 6 MB / API
   Gateway 10 MB response caps long before DynamoDB's 1 MB query pages. The
   deferred `limit`/`cursor` design (§2.3) is ready; enable it.
2. **Table lifecycle:** 10M items/day ≈ ~1 TB/year of storage. Add a TTL on
   `takenAtUtc` and/or periodic export to S3 — the "no third table" decision
   (§2.1) was about not splitting data, not about ignoring retention.
3. **Audit log via Kinesis Firehose** instead of per-request S3 `PutObject`:
   10M small objects/day is real PUT cost and small-object inefficiency.
   S3-as-buffer was rejected for measurements (read-your-writes, §2.1a) but
   is right for logs — just batched.
4. **Multi-region** (global tables + regional API GW) once the user base is
   global: latency and DR, not throughput.
5. **Split the Lambda** into ingest/retrieve functions (§2.1 layout) for
   blast radius and independent scaling; add provisioned concurrency if
   cold starts show up at burst.
6. **Per-user cost-based rate limiting** (WAF on `sub`) — abuse becomes an
   economic issue at this volume.
7. **Per-type table split** — only if a single type actually approaches a
   throughput ceiling (considered and rejected now as premature, §2.1); a GSI
   or a split is additive at that point, not a redesign.

Checks at every step: `npm test`, `npm run lint`, `npm run build`.

### User feedback.
- shared vs core in src are duplicate; put everything in core.
- justify glibc & muscl. Lets limit dependencies.
- double check need for devices table; functionality may be handled in cognito
- add iam roles to db

### User feedback — positions taken

- **shared vs core duplication → everything in core.** Agreed. Target layout:
  `src/core/` holds domain logic *and* the ports/wiring (identity, device
  registry, audit log, service composition); `src/entry/` shrinks to
  `lambda.ts` + `post/` + `get/` handlers that only translate HTTP ↔ core.
  One home for cross-cutting concerns; entry stays a thin adapter. (Code
  change, queued in §6.)
- **glibc vs musl, dependency diet.** We compile nothing and use only pure-JS
  AWS SDK v3 clients, so there are no native modules to break under musl.
  Decision: keep the default **Amazon Linux 2023 (glibc) `nodejs22.x`**
  runtime — no reason to pay Alpine/musl's edge-case tax for a Lambda whose
  image size doesn't matter here. Dependencies stay minimal:
  `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-s3`
  (audit log only). No frameworks, no ORM, no HTTP library.
- **Devices table vs Cognito — re-examined, keeping the table.** Cognito
  custom attributes *could* hold a user's device serials and remove the
  second table + one read. But they're not queryable by device, have
  per-user attribute limits, and couple pairing data to the IdP; the
  ownership check then rides inside the JWT instead of a cheap DB read. At
  this scope either works — and because the check sits behind the
  `DeviceRegistry` port (§4.3), switching to Cognito attributes later is a
  one-file change with no table-model impact. Keeping `devices`.
- **Split the Lambda IAM role into read and write (for the future Lambda split).**
  Agreed — instead of one role with all four DynamoDB actions, provision
  `…-lambda-write` (`PutItem`, `BatchWriteItem` on `measurements`, plus
  `s3:PutObject` for audit) and `…-lambda-read` (`GetItem` on `devices`,
  `Query` on `measurements`). The single Lambda keeps both for now, but when
  §2.1's split into two functions happens, each function already gets the
  least-privilege role it needs — ingest can never read, retrieve can never
  write.
- **IAM on the DB.** DynamoDB has no roles; the equivalent is policy scoping,
  already done at table-ARN level in `compute.tf`. Hardening queued: a
  `dynamodb:LeadingKeys` condition so the Lambda role can only touch
  `pk = <caller appId>` (item-level FGAC) — binds cleanly with Cognito
  *identity* pools; with the API Gateway JWT authorizer the app layer already
  forces `pk = sub`, so treat the condition as defense-in-depth. Optional:
  customer-managed KMS key for table encryption instead of the AWS-owned key.
