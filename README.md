# Measurements Service — Candidate Submission

See [ASSIGNMENT.md](ASSIGNMENT.md) for the assignment. Structure your answers below.

## How to run

```bash
npm install
npm test
npm run lint
npm run build
```

Your implementation lives in the `services/measurements` workspace (`src/core/` for
domain logic, `src/entry/` for your compute adapter); tests go in `test/`.

This repo's Terraform is meant to be applied locally as you work, not just
validated, `npm run infra:up` starts a local AWS emulator, then `terraform apply`
from `infrastructure/` deploys your table design there so you're developing and
testing against something real, not just satisfying a linter. See
`infrastructure/README.md` for the full walkthrough. (The only strictly required
*checks* are `terraform validate`/`fmt`, see `AGENTS.md`, but applying locally as
you go is how this is meant to be worked, not extra credit.)

## 1. Architectural overview

### System context

```mermaid
C4Context
  title System Context — Measurements Service
  Person(user, "User", "Measures blood pressure and weight at home")
  System_Ext(device, "OMRON device", "Blood pressure monitor, weight scale")
  System_Ext(app, "OMRON mobile app", "Syncs devices over Bluetooth, normalizes vendor formats")
  System(svc, "Measurements Service", "Ingests measurement submissions and makes measurements retrievable")

  Rel(user, device, "Takes measurements")
  Rel(device, app, "Syncs readings", "Bluetooth")
  Rel(app, svc, "Submits and retrieves measurements", "REST/JSON")
```

### Containers

```mermaid
C4Container
  title Containers — Measurements Service
  System_Ext(app, "OMRON mobile app", "Submits and retrieves measurements")
  System_Ext(cognito, "Cognito user pool", "App-user authentication; JWT issuer")

  Container_Boundary(svc, "Measurements Service") {
    Container(apigw, "API Gateway (HTTP API)", "JWT authorizer, throttling", "POST/GET /measurements")
    Container(lambda, "Measurements Lambda", "Node.js 22, one function routing POST/GET", "src/entry/lambda.ts")
    Container(core, "Core domain", "TypeScript, transport-unaware", "validate, ownership, dedupe, repository ports")
    ContainerDb(measurements, "measurements table", "DynamoDB on-demand", "pk=appId, sk=type#takenAtUtc#deviceId#contentHash")
    ContainerDb(devices, "devices table", "DynamoDB on-demand", "pk=appId, sk=deviceId registry")
    Container(s3, "Audit log bucket", "S3", "metadata-only ingest audit trail")
  }

  Rel(app, cognito, "Signs in", "OIDC")
  Rel(app, apigw, "REST/JSON + Bearer JWT")
  Rel(apigw, lambda, "AWS_PROXY integration")
  Rel(lambda, core, "calls")
  Rel(core, measurements, "BatchWriteItem / Query")
  Rel(core, devices, "GetItem (ownership check)")
  Rel(core, s3, "PutObject (audit)")
```

### Deployment

```mermaid
C4Deployment
  title Measurements Service (single region)
  Deployment_Node(aws, "AWS region", "us-east-1") {
    Deployment_Node(cog, "Cognito", "User pool + mobile app client")
    Deployment_Node(gw, "API Gateway HTTP API", "JWT authorizer, $default stage, throttled")
    Deployment_Node(fn, "Lambda", "nodejs22.x, 256 MB, 10 s, IAM role scoped to the two tables + audit bucket")
    Deployment_Node(dyn, "DynamoDB", "measurements + devices, PAY_PER_REQUEST")
    Deployment_Node(bucket, "S3", "audit-log bucket, public access blocked")
  }
```

All infrastructure is Terraform in `infrastructure/` (`measurement-storage.tf`,
`http-api.tf`, `compute.tf`, `auth.tf`, `audit-log.tf`, `monitoring.tf`);
`terraform validate` and `plan` are green. The community-tier subset
(DynamoDB, S3, IAM, Lambda, SNS/CloudWatch alarms) was applied to LocalStack and
exercised live; API Gateway v2 and Cognito are pro-only in free LocalStack, so
those are validated by `validate`/`plan` only.

### Rationale

![Architecture diagram](docs/architecture.drawio.png)

_Architecture diagram: [docs/architecture.drawio.png](docs/architecture.drawio.png)._

Fully serverless: no need to get dirty with network config or scaling.

API gateway to handle ingestion and some basic security.
Cognito to keep the endpoint secure. I suspect this is a placeholder for another SSO
tool or equivalent. LocalStack free does not support API Gateway or Cognito, and
Cognito is always a bit faffy; so some development effort likely remains.

One Lambda functionally split between POST and GET for future isolation if needed for scale.
Also split core methods like auth and formatting to be exported into a layer. Note dedicated
dbroles roles for extra security.

Dynamo to do dynamo things. More in the next section.

S3 logs, CloudWatch alarms, and a subscription-less SNS topic for some monitoring. I'd expect S3 logs
are a placeholder for something stronger. i.e. datadog, but just to have something for now.

Terraform split by subject, not by resource. I don't like obfuscating a common 's3' module to
be imported everywhere. (and potentially break everything, and introduce dependency hell.)

**Flow (POST):** API Gateway JWT authorizer → Lambda → identity (`sub`) →
validate body (400) → ownership check on `devices` (403) → canonicalize, hash,
batch-write → audit metadata to S3 → 202. 
**Flow (GET):** identity → validate
params (400) → range Query → 200 array of `Measurement` (shape written back into
`openapi.yaml`). Pagination (`limit`/`cursor`) is designed but deferred to keep
the given query params untouched; the repository already pages via
`LastEvaluatedKey`.

## 2. Data structure and flow

Two DynamoDB tables, both keyed `pk`/`sk`:

- **`measurements`** — one item per measurement.
  - `pk = appId` — the opaque JWT `sub` of the caller (never a name/email).
  - `sk = "<type>#<takenAtUtc>#<deviceId>#<contentHash>"` — e.g.
    `blood_pressure#2026-08-25T19:18:03.000Z#HEM-7361T#BP-4F2A-009318#9f2c…`.
  - `GET ?type&from&to` is a single `Query`: `pk = appId AND sk BETWEEN
    "<type>#<from>" AND "<type>#<to>…"` — one partition, one range scan, **no GSI**.
    `takenAt` is normalized to UTC ISO for ordering; the original device-local
    string is kept as an attribute.

- **`devices`** — application->device registry, `pk = appId`, `sk = "<model>#<serialNumber>"`.
  Written by the (out-of-scope) pairing flow; read for the ownership check.

**Duplicates:** 
Duplicates are handled by content-addressed idempotency with the hash inside the sort key — no reads, no pre-checks, the write itself is the dedupe point:

 1. Each measurement becomes its own item. A submission of N measurements is N items, written with BatchWriteItem (chunks of 25). Identical items within one submission are deduped in memory first, because BatchWriteItem rejects duplicate keys in a single batch.
 2. The sort key ends in a content hash. sk = "<type>#<takenAtUtc>#<deviceId>#<contentHash>", where contentHash is a truncated sha256 of the canonicalized measurement (type + takenAtUtc + values, with optional fields normalized — absent irregular_heartbeat ≡ false, absent impedance_ohm ≡ 0 — so the same reading always hashes the same).
 3. Same content ⇒ same key ⇒ harmless overwrite. A retried push or a device re-sync overlap (the fixtures' resync files re-deliver byte-identical readings) produces the identical sk, so the PutItem simply overwrites the existing item with identical data. One write per measurement, zero reads, and atomic — two concurrent copies of the same push can't both "win" a check because there is no check; last write wins with identical bytes.
 4. Different content at the same timestamp stays distinct. Two genuinely different readings taken at the same takenAt on the same device hash differently, so they get different sks and never collide — that edge is designed away rather than accepted.
 5. Lambda batch writes dedup within the batch. So dups in the same upload are handled before the db.
 6. Added 2 new fixtures to validate : identical measurements with different device, and unexpected value. (Maybe from a newly released device.)

Deliberately rejected: SELECT-then-PUT (read-before-write) — it doubles DB cost and races, since two concurrent copies would both pass the existence check. The atomic overwrite is free and race-free.

**Considerations**
- Are there any other expected query paths. May have to add a GSI or such to handle anything beyond one-off queries.
- Scale, if scale becomes an issue. We may consider a table per measurement type. Again depends on expected quries.
- GDPR & retention. Need to decide how to manage it.


## 3. Implementation in TypeScript

- `src/core/` — everything domain + ports: `submission.ts` (given), `measurement.ts`
  (canonical read type), `keys.ts`, `validation.ts`, `measurement-repository.ts`,
  `device-registry.ts`, `audit-log.ts`, `identity.ts`, `service.ts` (composition
  root), `http.ts`.
- `src/entry/` — thin adapter: `lambda.ts` (exported `handler(event)` + injectable
  `route(event, service)`), `post/handler.ts`, `get/handler.ts`.
- Auth is behind ports (`IdentityVerifier`, `DeviceRegistry`, `AuditLog`) with
  `AUTH_MODE=off` selecting permissive stubs — swappable/revocable by config.
- Tests (35): repository behavior on in-process dynalite (round-trip, retry,
  re-sync overlap, same-timestamp collision, user/type isolation, registry),
  validation rules, and the entry handler with in-memory fakes (202/400/403/404,
  POST→GET round-trip, audit entry contains no values/serials).
- Left out deliberately: pagination params, clock-skew rejection of far-future
  `takenAt`, observability alarms (noted in "Before production").

## 4. AI usage
Used Mistral code in my IDE's (vscodium) terminal. (I know it's not the most capable, but I trust them the most.)
I prefer vscodium because its lighter than vscode. I avoid plugins in favor of terminal tools; but while I don't mind VIM'ing around servers, a filesystem interface is nice.

Started with a discussion to validate my architecture, and identify any blind spots. This is described in [docs/PLAN.md](docs/PLAN.md).
Here Mistral and I outlined some considerations and I left some failed ideas in to show the design iterations.
From docs/PLAN.md Mistral developed the work. I reviewed the PRs, added feedback to the docs/PLAN.md Mistral iterated. This went around 3 times.

Every AI-generated artifact was verified by
execution: `npm test` (35 green), `npm run lint`, `npm run build`, `terraform
validate`/`plan`, a LocalStack `apply` + live `docs/validate-local.sh` run
(202/403/400/200 with correct dedupe), and the dynalite test suite. AI output was
treated as a draft, not a source of truth — it produced two real bugs that only
execution caught (the Lambda context/service signature issue and the ESM
package-manifest issue), both fixed and covered by tests.

Due to API Gateway, Cognito and SNS not being supported by LocalStack. Also co-authored "docs/validate-local.sh" to apply the fixtures
directly to the lambdas and validate behavior.

While Mistral coded, I drew the architecture diagram and wrote (most of) this....and crocheted a bit; winter vibes.

## 5. What could another team leverage from this setup?

- **The core ports** (`IdentityVerifier`, `DeviceRegistry`, `MeasurementRepository`,
  `AuditLog`) — a new device integration implements/reuses these without touching
  transport; auth can be swapped or disabled by config (`AUTH_MODE`).
- **The key scheme as a recipe**: `pk = caller, sk = type#time#device#contentHash`
  gives user-scoped range queries + idempotent writes for any measurement type —
  a new type is just a new `sk` prefix and a new `values` variant, no infra change.
- **Fixtures as contract tests**: `fixtures/` + the repository tests double as an
  executable spec for dedupe/re-sync semantics.
- **The validation script**: `docs/validate-local.sh` shows how to bring up
  LocalStack, seed data, and smoke the API without a real AWS account.
- **Jumping point**: The entire project can be a nice place to swap out the lambda
  to accomplish other serverless things.

## Before production

- Force pagination (`limit`/`cursor`) — unbounded GETs hit response-size caps.
- TTL or export lifecycle on `measurements` (retention/GDPR), PITR, CMK encryption.
- Per-user cost-based WAF rules; consider multi-region (global tables) for a
  global user base; split the Lambda into ingest/retrieve (roles already exist).
- Device pairing flow as a first-class, audited API.
- Refinement with stakeholders on potential query paths. The current design can handle
one-off queries by DeviceSerial or such; but if these are to become standard we will
have to include a GSI or additional tables.
- Multi region & DR considerations. Backups, snapshots etc.
- Validate on real AWS with cleaned up endpoints and such

## AI usage and verification

More or less described in Part 4.
