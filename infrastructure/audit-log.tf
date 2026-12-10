# Audit log destination: one JSON object per accepted submission, written by
# the Lambda under audit/submissions/yyyy-mm-dd/<userId>/<uuid>.json.
# Metadata only — the Lambda never writes measurement values or serials here.

resource "aws_s3_bucket" "audit_log" {
  bucket = "${module.label.id}-audit-log"

  tags = module.label.tags
}

resource "aws_s3_bucket_public_access_block" "audit_log" {
  bucket = aws_s3_bucket.audit_log.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
