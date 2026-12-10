# Compute: the single measurements Lambda (see PLAN.md §2.1 — one function
# routing POST/GET, structured so ingest and retrieval can later be split
# into two functions) plus the IAM role it runs with.

locals {
  service_dist = "${path.module}/../services/measurements/dist"
}

data "archive_file" "service" {
  type        = "zip"
  source_dir  = local.service_dist
  output_path = "${path.module}/.build/measurements-service.zip"
}

resource "aws_iam_role" "lambda" {
  name = "${module.label.id}-lambda"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = module.label.tags
}

# Least-privilege roles ready for the future split into ingest/retrieve
# functions (§2.1): the write role can never read, the read role can never
# write. The single Lambda below still uses the combined role until then.
resource "aws_iam_role" "lambda_write" {
  name = "${module.label.id}-lambda-write"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = module.label.tags
}

resource "aws_iam_role_policy" "lambda_write" {
  name = "${module.label.id}-lambda-write"
  role = aws_iam_role.lambda_write.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem", "dynamodb:BatchWriteItem"]
        Resource = aws_dynamodb_table.measurements.arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.audit_log.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_iam_role" "lambda_read" {
  name = "${module.label.id}-lambda-read"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = module.label.tags
}

resource "aws_iam_role_policy" "lambda_read" {
  name = "${module.label.id}-lambda-read"
  role = aws_iam_role.lambda_read.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem"]
        Resource = aws_dynamodb_table.devices.arn
      },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = aws_dynamodb_table.measurements.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_iam_role_policy" "lambda" {
  name = "${module.label.id}-lambda"
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem", "dynamodb:BatchWriteItem", "dynamodb:GetItem", "dynamodb:Query"]
        Resource = [aws_dynamodb_table.measurements.arn, aws_dynamodb_table.devices.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.audit_log.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_lambda_function" "measurements" {
  function_name = module.label.id
  role          = aws_iam_role.lambda.arn
  runtime       = "nodejs22.x"
  handler       = "entry/index.handler"
  filename      = data.archive_file.service.output_path

  memory_size = 256
  timeout     = 10

  environment {
    variables = {
      MEASUREMENTS_TABLE = aws_dynamodb_table.measurements.name
      DEVICES_TABLE      = aws_dynamodb_table.devices.name
      AUDIT_LOG_BUCKET   = aws_s3_bucket.audit_log.bucket
      AUTH_MODE          = "jwt"
      # LocalStack only: inside the emulated Lambda, LocalStack is the host.
      # Omit in real AWS (the SDK then uses the regional DynamoDB endpoint).
      DYNAMODB_ENDPOINT = "http://host.docker.internal:4566"
    }
  }

  tags = module.label.tags
}

resource "aws_cloudwatch_log_group" "measurements" {
  name              = "/aws/lambda/${aws_lambda_function.measurements.function_name}"
  retention_in_days = 14

  tags = module.label.tags
}
