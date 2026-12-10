# The data model of the measurements service — two tables, both on-demand.
#
# measurements (the required design artifact)
# ---------------------------------------------
# One item per measurement. Serves the single retrieval access pattern of
# openapi.yaml — GET /measurements?type&from&to scoped to the caller:
#
#   pk = userId                                  (from the verified JWT)
#   sk = "<type>#<takenAtUtc>#<deviceId>#<contentHash>"
#
# The Query is: pk = caller AND sk BETWEEN "<type>#<from>" AND "<type>#<to>…"
# — one partition, one range scan, no GSI. The contentHash tail makes writes
# idempotent: a retried push or device re-sync hashes to the same sk and
# harmlessly overwrites the identical item, while two genuinely different
# readings at the same takenAt hash differently and never collide.
#
# devices
# -------
# The user → device registry behind the ownership check on both operations.
# One item per registered device:
#
#   pk = userId
#   sk = deviceId  ("<model>#<serialNumber>")
#
# "Is this device mine?" (ingest) and "which devices are mine?" (retrieval
# scoping) are cheap point reads / partition scans. Written by the device
# pairing flow, which is outside this service.

resource "aws_dynamodb_table" "measurements" {
  name         = "${module.label.id}-measurements"
  billing_mode = "PAY_PER_REQUEST"

  hash_key  = "pk"
  range_key = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  tags = module.label.tags
}

resource "aws_dynamodb_table" "devices" {
  name         = "${module.label.id}-devices"
  billing_mode = "PAY_PER_REQUEST"

  hash_key  = "pk"
  range_key = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  tags = module.label.tags
}
