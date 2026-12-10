import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type {
  AuditLog,
  DeviceRegistry,
  Measurement,
  MeasurementRepository,
  MeasurementSubmission,
  MeasurementType,
  SubmissionAuditEntry,
} from '../services/measurements/src/core/index.js';
import { route as handler } from '../services/measurements/src/entry/index.js';
import type { ApiEvent } from '../services/measurements/src/entry/index.js';
import { PermissiveIdentityVerifier, UnauthorizedError } from '../services/measurements/src/core/identity.js';
import type { Service } from '../services/measurements/src/core/service.js';

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), 'fixtures', name), 'utf-8');
}

interface FakeService extends Service {
  auditEntries: SubmissionAuditEntry[];
}

function makeService(overrides: Partial<Service> = {}): FakeService {
  const stored: Measurement[] = [];
  const service: FakeService = {
    auditEntries: [],
    identity: overrides.identity ?? new PermissiveIdentityVerifier(),
    devices: undefined as unknown as DeviceRegistry,
    measurements: undefined as unknown as MeasurementRepository,
    audit: undefined as unknown as AuditLog,
  };
  const audit: AuditLog = {
    recordSubmission: async (entry) => {
      service.auditEntries.push(entry);
    },
  };
  const devices: DeviceRegistry = {
    isDeviceOwned: async (_appId, device) => device.serialNumber === 'BP-4F2A-009318',
  };
  const measurements: MeasurementRepository = {
    storeSubmission: async (appId, submission: MeasurementSubmission) => {
      for (const m of submission.measurements) {
        stored.push({ device: submission.device, type: m.type, takenAt: m.takenAt, values: m.values });
      }
    },
    findByTypeAndRange: async (_appId, type: MeasurementType, from: Date, to: Date) =>
      stored.filter(
        (m) => m.type === type && new Date(m.takenAt) >= from && new Date(m.takenAt) <= to
      ),
  };
  service.devices = devices;
  service.measurements = measurements;
  service.audit = overrides.audit ?? audit;
  return service;
}

function postEvent(body: unknown): ApiEvent {
  return {
    rawPath: '/measurements',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    requestContext: { http: { method: 'POST' } },
  };
}

function getEvent(query: Record<string, string>): ApiEvent {
  return {
    rawPath: '/measurements',
    queryStringParameters: query,
    requestContext: { http: { method: 'GET' } },
  };
}

describe('lambda entry', () => {
  it('accepts a valid submission with 202', async () => {
    const response = await handler(postEvent(fixture('app-submission-blood-pressure.json')), makeService());
    expect(response.statusCode).toBe(202);
  });

  it('writes a metadata-only audit entry on ingest (no values, no serials)', async () => {
    const service = makeService();
    await handler(postEvent(fixture('app-submission-blood-pressure.json')), service);
    const entry = service.auditEntries[0];
    expect(entry?.measurementCount).toBe(2);
    expect(entry?.contentHashes).toHaveLength(2);
    expect(JSON.stringify(entry)).not.toContain('systolic_mmhg');
    expect(JSON.stringify(entry)).not.toContain('BP-4F2A-009318');
  });

  it('rejects invalid JSON with 400', async () => {
    const response = await handler(postEvent('{not json'), makeService());
    expect(response.statusCode).toBe(400);
  });

  it('rejects a submission from an unregistered device with 403', async () => {
    const response = await handler(postEvent(fixture('app-submission-body-mass.json')), makeService());
    expect(response.statusCode).toBe(403);
  });

  it('rejects a GET with missing params with 400', async () => {
    const response = await handler(getEvent({ type: 'body_mass' }), makeService());
    expect(response.statusCode).toBe(400);
  });

  it('rejects a GET with an unknown type with 400', async () => {
    const response = await handler(
      getEvent({ type: 'heart_rate', from: '2026-08-25T00:00:00Z', to: '2026-08-27T00:00:00Z' }),
      makeService()
    );
    expect(response.statusCode).toBe(400);
  });

  it('round-trips: POST then GET returns the stored measurements', async () => {
    const service = makeService();
    await handler(postEvent(fixture('app-submission-blood-pressure.json')), service);
    const response = await handler(
      getEvent({ type: 'blood_pressure', from: '2026-08-25T00:00:00Z', to: '2026-08-27T00:00:00Z' }),
      service
    );
    expect(response.statusCode).toBe(200);
    const items = JSON.parse(response.body) as Measurement[];
    expect(items).toHaveLength(2);
    expect(items[0]?.takenAt).toBe('2026-08-25T08:14:12+02:00');
  });

  it('returns 403 when the identity verifier rejects the caller', async () => {
    const service = makeService({
      identity: {
        verify: () => {
          throw new UnauthorizedError();
        },
      },
    });
    const response = await handler(postEvent(fixture('app-submission-blood-pressure.json')), service);
    expect(response.statusCode).toBe(403);
  });

  it('returns 404 for unknown routes', async () => {
    const response = await handler(
      { rawPath: '/nope', requestContext: { http: { method: 'GET' } } },
      makeService()
    );
    expect(response.statusCode).toBe(404);
  });
});
