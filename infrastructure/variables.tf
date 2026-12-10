variable "aws_region" {
  description = "AWS region — used for the Cognito issuer URL in the API Gateway JWT authorizer."
  type        = string
  default     = "us-east-1"
}
