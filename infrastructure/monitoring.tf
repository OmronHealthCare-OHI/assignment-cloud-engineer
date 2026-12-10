# Observability: SNS topic for alarm notifications + CloudWatch alarms on the
# service's failure signals. All alarms are free to create; they only cost if
# they fire into SNS.

resource "aws_sns_topic" "alarms" {
  name = "${module.label.id}-alarms"

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  alarm_name          = "${module.label.id}-lambda-errors"
  alarm_description   = "Measurements Lambda invocation errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.measurements.function_name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "lambda_throttles" {
  alarm_name          = "${module.label.id}-lambda-throttles"
  alarm_description   = "Measurements Lambda throttled invocations"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  dimensions          = { FunctionName = aws_lambda_function.measurements.function_name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "lambda_duration_p99" {
  alarm_name          = "${module.label.id}-lambda-duration-p99"
  alarm_description   = "Lambda p99 duration approaching the 10s timeout"
  namespace           = "AWS/Lambda"
  metric_name         = "Duration"
  dimensions          = { FunctionName = aws_lambda_function.measurements.function_name }
  extended_statistic  = "p99"
  period              = 300
  evaluation_periods  = 1
  threshold           = 9000 # ms
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${module.label.id}-api-5xx"
  alarm_description   = "API Gateway 5xx responses"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5XXError"
  dimensions          = { ApiName = aws_apigatewayv2_api.measurements.name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "dynamodb_throttles" {
  for_each = {
    measurements = aws_dynamodb_table.measurements.name
    devices      = aws_dynamodb_table.devices.name
  }
  alarm_name          = "${module.label.id}-ddb-throttles-${each.key}"
  alarm_description   = "Throttled requests on the ${each.value} table"
  namespace           = "AWS/DynamoDB"
  metric_name         = "ThrottledRequests"
  dimensions          = { TableName = each.value }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}

resource "aws_cloudwatch_metric_alarm" "audit_bucket_errors" {
  alarm_name          = "${module.label.id}-audit-bucket-errors"
  alarm_description   = "S3 error responses on the audit log bucket"
  namespace           = "AWS/S3"
  metric_name         = "5xxErrors"
  dimensions          = { BucketName = aws_s3_bucket.audit_log.bucket }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  tags = module.label.tags
}
