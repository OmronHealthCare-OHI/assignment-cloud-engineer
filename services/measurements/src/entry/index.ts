// Wire your core to the compute you chose in element 1. Keep this layer thin:
// it translates transport in/out and calls core.
export { handler, route } from './lambda.js';
export type { ApiEvent, ApiResponse } from '../core/http.js';
export type { Service } from '../core/service.js';
export { buildService } from '../core/service.js';
