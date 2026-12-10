# The HTTP API perimeter from openapi.yaml: POST/GET /measurements, both
# behind the Cognito JWT authorizer, both served by the measurements Lambda.

resource "aws_apigatewayv2_api" "measurements" {
  name          = "${module.label.id}-api"
  protocol_type = "HTTP"

  tags = module.label.tags
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  name             = "${module.label.id}-cognito"
  api_id           = aws_apigatewayv2_api.measurements.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = "https://cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.app_users.id}"
    audience = [aws_cognito_user_pool_client.mobile_app.id]
  }
}

resource "aws_apigatewayv2_integration" "measurements" {
  api_id                 = aws_apigatewayv2_api.measurements.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.measurements.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "post_measurements" {
  api_id             = aws_apigatewayv2_api.measurements.id
  route_key          = "POST /measurements"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
  target             = "integrations/${aws_apigatewayv2_integration.measurements.id}"
}

resource "aws_apigatewayv2_route" "get_measurements" {
  api_id             = aws_apigatewayv2_api.measurements.id
  route_key          = "GET /measurements"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
  target             = "integrations/${aws_apigatewayv2_integration.measurements.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.measurements.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 100
    throttling_rate_limit  = 100
  }

  tags = module.label.tags
}

resource "aws_lambda_permission" "api_gateway" {
  function_name = aws_lambda_function.measurements.function_name
  action        = "lambda:InvokeFunction"
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.measurements.execution_arn}/*/*"
}
