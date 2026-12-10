import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';

import { NoopAuditLog, S3AuditLog, type AuditLog } from './audit-log.js';
import { DynamoDbDeviceRegistry, type DeviceRegistry } from './device-registry.js';
import { DynamoDbMeasurementRepository, type MeasurementRepository } from './measurement-repository.js';
import { ApiGatewayJwtVerifier, PermissiveIdentityVerifier, type IdentityVerifier } from './identity.js';

/**
 * Composition root: wires core to the chosen compute. Everything auth-related
 * is behind ports and selected by env, so the auth system can be revoked or
 * replaced (AUTH_MODE=off|jwt) without touching the handlers.
 */
export interface Service {
  identity: IdentityVerifier;
  devices: DeviceRegistry;
  measurements: MeasurementRepository;
  audit: AuditLog;
}

export function buildService(env: NodeJS.ProcessEnv = process.env): Service {
  const docClient = DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: env.AWS_REGION ?? 'us-east-1',
      ...(env.DYNAMODB_ENDPOINT ? { endpoint: env.DYNAMODB_ENDPOINT } : {}),
    })
  );

  const audit: AuditLog = env.AUDIT_LOG_BUCKET
    ? new S3AuditLog(
        new S3Client({
          region: env.AWS_REGION ?? 'us-east-1',
          ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
        }),
        env.AUDIT_LOG_BUCKET
      )
    : new NoopAuditLog();

  return {
    identity: env.AUTH_MODE === 'off' ? new PermissiveIdentityVerifier() : new ApiGatewayJwtVerifier(),
    devices: new DynamoDbDeviceRegistry(docClient, env.DEVICES_TABLE ?? 'devices'),
    measurements: new DynamoDbMeasurementRepository(docClient, env.MEASUREMENTS_TABLE ?? 'measurements'),
    audit,
  };
}
