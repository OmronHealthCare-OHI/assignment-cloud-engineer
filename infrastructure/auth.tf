# Authentication for the HTTP API: a Cognito user pool whose JWTs the
# API Gateway authorizer validates (see http-api.tf). The mobile app signs in
# against this pool; no API keys on devices.

resource "aws_cognito_user_pool" "app_users" {
  name = "${module.label.id}-app-users"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  tags = module.label.tags
}

resource "aws_cognito_user_pool_client" "mobile_app" {
  name         = "${module.label.id}-mobile-app"
  user_pool_id = aws_cognito_user_pool.app_users.id

  # Public client (mobile app): no secret, auth-code flow with the app.
  generate_secret                      = false
  explicit_auth_flows                  = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  allowed_oauth_flows_user_pool_client = false
}
