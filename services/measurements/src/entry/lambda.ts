import { ValidationError } from '../core/index.js';
import { handleGet } from './get/handler.js';
import { handlePost } from './post/handler.js';
import type { ApiEvent, ApiResponse } from '../core/http.js';
import { json } from '../core/http.js';
import { UnauthorizedError } from '../core/identity.js';
import { buildService, type Service } from '../core/service.js';

/**
 * Single Lambda entry point. Routes POST vs GET to the post/ and get/
 * handlers; splitting into two Lambdas later is moving those two calls into
 * separate handlers, not restructuring.
 */
/**
 * Injectable core: tests pass a fake Service. The exported `handler` below is
 * the Lambda entry — it must NOT accept a service parameter, because Lambda
 * passes the invocation context as the second argument.
 */
export async function route(event: ApiEvent, service: Service): Promise<ApiResponse> {
  try {
    const method = event.requestContext.http.method.toUpperCase();
    if (method === 'POST' && event.rawPath === '/measurements') return await handlePost(event, service);
    if (method === 'GET' && event.rawPath === '/measurements') return await handleGet(event, service);
    return json(404, { error: 'not found' });
  } catch (error) {
    if (error instanceof ValidationError) return json(400, { error: error.message, problems: error.problems });
    if (error instanceof UnauthorizedError) return json(403, { error: error.message });
    console.error('unhandled error', error);
    return json(500, { error: 'internal error' });
  }
}

export const handler = (event: ApiEvent): Promise<ApiResponse> => route(event, buildService());
