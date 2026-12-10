// The domain logic of the measurements service: ingesting submissions,
// retrieving measurements, talking to storage. Transport-unaware and
// directly testable — the entry layer only adapts HTTP to these.
export type { Measurement, MeasurementValues } from './measurement.js';
export type {
  BloodPressureMeasurement,
  BodyMassMeasurement,
  MeasurementSubmission,
  MeasurementType,
  SubmittedMeasurement,
} from './submission.js';
export { deviceId, contentHash, measurementKeys, rangeBounds } from './keys.js';
export { validateSubmission, ValidationError } from './validation.js';
export { DynamoDbMeasurementRepository, type MeasurementRepository } from './measurement-repository.js';
export { DynamoDbDeviceRegistry, type DeviceRegistry } from './device-registry.js';
export { NoopAuditLog, S3AuditLog, submissionAuditEntry, type AuditLog, type SubmissionAuditEntry } from './audit-log.js';
export { ApiGatewayJwtVerifier, PermissiveIdentityVerifier, UnauthorizedError, type IdentityVerifier } from './identity.js';
export { buildService, type Service } from './service.js';
export type { ApiEvent, ApiResponse } from './http.js';
