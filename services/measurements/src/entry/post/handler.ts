import { submissionAuditEntry, validateSubmission, ValidationError } from '../../core/index.js';
import { UnauthorizedError } from '../../core/identity.js';
import type { ApiEvent, ApiResponse } from '../../core/http.js';
import { json } from '../../core/http.js';
import type { Service } from '../../core/service.js';

/**
 * POST /measurements — ingest one submission from the mobile app.
 * Verify caller → check device ownership → validate → idempotent store.
 */
export async function handlePost(event: ApiEvent, service: Service): Promise<ApiResponse> {
  const appId = service.identity.verify(event);

  let parsed: unknown;
  try {
    parsed = JSON.parse(event.body ?? '');
  } catch {
    throw new ValidationError(['body must be valid JSON']);
  }
  const submission = validateSubmission(parsed);

  const owned = await service.devices.isDeviceOwned(appId, submission.device);
  if (!owned) {
    throw new UnauthorizedError('device is not registered to this user');
  }

  await service.measurements.storeSubmission(appId, submission);

  // Audit is fire-and-forget metadata; it must never fail the request.
  try {
    await service.audit.recordSubmission(submissionAuditEntry(appId, submission));
  } catch (error) {
    console.error('audit log write failed', error);
  }

  return json(202, { accepted: submission.measurements.length });
}
