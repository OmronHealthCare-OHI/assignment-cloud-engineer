// Minimal API Gateway HTTP API (v2) event/response shapes — keeps the entry
// layer free of extra type dependencies while staying close to the real wire.

export interface ApiEvent {
  rawPath: string;
  body?: string | null;
  queryStringParameters?: Record<string, string | undefined>;
  requestContext: {
    http: { method: string };
    authorizer?: { jwt?: { claims?: Record<string, unknown> } };
  };
}

export interface ApiResponse {
  statusCode: number;
  headers?: Record<string, string>;
  body: string;
}

export function json(statusCode: number, payload: unknown): ApiResponse {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}
