import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DynamoDbDeviceRegistry,
  DynamoDbMeasurementRepository,
  type MeasurementRepository,
  type MeasurementSubmission,
} from '../services/measurements/src/core/index.js';
import { startLocalDynamoDB, type LocalDynamoDB } from './helpers/dynamodb.js';

const USER = 'user-1';

function fixture(name: string): MeasurementSubmission {
  return JSON.parse(readFileSync(join(process.cwd(), 'fixtures', name), 'utf-8')) as MeasurementSubmission;
}

// Table definitions mirror infrastructure/measurement-storage.tf:
// pk (HASH) + sk (RANGE) on both tables.
async function createTable(db: LocalDynamoDB, name: string): Promise<void> {
  await db.client.send(
    new CreateTableCommand({
      TableName: name,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
    })
  );
}

describe('measurement repository', () => {
  let db: LocalDynamoDB;
  let repository: MeasurementRepository;

  beforeAll(async () => {
    db = await startLocalDynamoDB();
    await createTable(db, 'measurements');
    await createTable(db, 'devices');

    repository = new DynamoDbMeasurementRepository(db.docClient, 'measurements');
  });

  afterAll(async () => {
    await db.stop();
  });

  it('is wired to the in-process DynamoDB', () => {
    expect(repository).toBeDefined();
  });

  it('stores a submission and retrieves its measurements by type and time range', async () => {
    await repository.storeSubmission(USER, fixture('app-submission-blood-pressure.json'));

    const all = await repository.findByTypeAndRange(
      USER,
      'blood_pressure',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-27T00:00:00Z')
    );
    expect(all).toHaveLength(2);
    // Sorted by takenAt via the sort key; original device-local offset preserved.
    expect(all.map((m) => m.takenAt)).toEqual([
      '2026-08-25T08:14:12+02:00',
      '2026-08-25T21:18:03+02:00',
    ]);
    expect(all[0]?.device.serialNumber).toBe('BP-4F2A-009318');
    expect(all[1]?.values).toEqual({
      systolic_mmhg: 134,
      diastolic_mmhg: 88,
      pulse_bpm: 76,
      irregular_heartbeat: true,
    });

    // A narrower range returns the matching subset (08:14:12+02:00 = 06:14:12Z).
    const morning = await repository.findByTypeAndRange(
      USER,
      'blood_pressure',
      new Date('2026-08-25T05:00:00Z'),
      new Date('2026-08-25T10:00:00Z')
    );
    expect(morning).toHaveLength(1);
    expect(morning[0]?.takenAt).toBe('2026-08-25T08:14:12+02:00');

    // Other type and other user are isolated by the key scheme.
    expect(
      await repository.findByTypeAndRange(USER, 'body_mass', new Date('2026-08-25T00:00:00Z'), new Date('2026-08-27T00:00:00Z'))
    ).toHaveLength(0);
    expect(
      await repository.findByTypeAndRange('user-2', 'blood_pressure', new Date('2026-08-25T00:00:00Z'), new Date('2026-08-27T00:00:00Z'))
    ).toHaveLength(0);
  });

  it('stores device, deviceId and type as top-level columns', async () => {
    const { ScanCommand } = await import('@aws-sdk/client-dynamodb');
    const scan = await db.client.send(new ScanCommand({ TableName: 'measurements' }));
    const bpItems = (scan.Items ?? []).filter((i) => i.sk?.S?.startsWith('blood_pressure#'));
    expect(bpItems.length).toBeGreaterThan(0);
    for (const item of bpItems) {
      expect(item.deviceId?.S).toBe('HEM-7361T#BP-4F2A-009318');
      expect(item.type?.S).toBe('blood_pressure');
      expect(item.device?.M?.serialNumber?.S).toBe('BP-4F2A-009318');
    }
  });

  it('handles the same submission delivered twice (a retried push) without duplicating', async () => {
    const submission = fixture('app-submission-blood-pressure.json');
    await repository.storeSubmission(USER, submission);
    await repository.storeSubmission(USER, submission); // retried push

    const stored = await repository.findByTypeAndRange(
      USER,
      'blood_pressure',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-27T00:00:00Z')
    );
    expect(stored).toHaveLength(2);
  });

  it('handles the re-sync overlap without duplicating', async () => {
    // The resync re-delivers 2026-08-25T21:18:03+02:00 byte-identical to the
    // earlier submission, plus two new readings — the overlap must not
    // create a second row.
    await repository.storeSubmission(USER, fixture('app-submission-blood-pressure-resync.json'));

    const stored = await repository.findByTypeAndRange(
      USER,
      'blood_pressure',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-27T00:00:00Z')
    );
    // 2 from the original + 2 new from the resync; the re-delivered
    // 21:18:03 reading is deduped by its content hash (4, not 5).
    expect(stored).toHaveLength(4);
    expect(stored.map((m) => m.takenAt)).toEqual([
      '2026-08-25T08:14:12+02:00',
      '2026-08-25T21:18:03+02:00',
      '2026-08-26T08:02:44+02:00',
      '2026-08-26T08:05:10+02:00',
    ]);
  });

  it('handles the body-mass re-sync overlap without duplicating', async () => {
    await repository.storeSubmission(USER, fixture('app-submission-body-mass.json'));
    await repository.storeSubmission(USER, fixture('app-submission-body-mass-resync.json'));

    const stored = await repository.findByTypeAndRange(
      USER,
      'body_mass',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-27T00:00:00Z')
    );
    expect(stored).toHaveLength(2);
    expect(stored.map((m) => m.takenAt)).toEqual(['2026-08-25T07:34:35Z', '2026-08-26T07:41:12Z']);
  });

  it('keeps measurements from different serials of the same model distinct', async () => {
    await repository.storeSubmission(USER, fixture('app-submission-blood-pressure-diff-serial.json'));

    const stored = await repository.findByTypeAndRange(
      USER,
      'blood_pressure',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-27T00:00:00Z')
    );
    // 4 from BP-4F2A-009318 + 2 from BP-4F2A-999999, all under the same appId.
    expect(stored).toHaveLength(6);
    const serials = new Set(stored.map((m) => m.device.serialNumber));
    expect(serials).toEqual(new Set(['BP-4F2A-009318', 'BP-4F2A-999999']));
  });

  it('keeps two genuinely different readings at the same takenAt distinct', async () => {
    const base = fixture('app-submission-body-mass.json');
    const different = structuredClone(base);
    different.measurements[0]!.values = { body_mass_g: 83000, impedance_ohm: 512 };
    await repository.storeSubmission(USER, different);

    const stored = await repository.findByTypeAndRange(
      USER,
      'body_mass',
      new Date('2026-08-25T00:00:00Z'),
      new Date('2026-08-26T00:00:00Z')
    );
    // Same timestamp, different values → contentHash differs → both kept.
    expect(stored).toHaveLength(2);
  });
});

describe('device registry', () => {
  let db: LocalDynamoDB;
  let registry: DynamoDbDeviceRegistry;

  beforeAll(async () => {
    db = await startLocalDynamoDB();
    await createTable(db, 'devices');
    registry = new DynamoDbDeviceRegistry(db.docClient, 'devices');

    await db.docClient.send(
      new PutCommand({
        TableName: 'devices',
        Item: { pk: USER, sk: 'HEM-7361T#BP-4F2A-009318', registeredAt: '2026-08-01T00:00:00Z' },
      })
    );
  });

  afterAll(async () => {
    await db.stop();
  });

  it('recognizes a device registered to the user', async () => {
    await expect(
      registry.isDeviceOwned(USER, { model: 'HEM-7361T', serialNumber: 'BP-4F2A-009318' })
    ).resolves.toBe(true);
  });

  it('rejects devices registered to someone else or not at all', async () => {
    await expect(
      registry.isDeviceOwned('user-2', { model: 'HEM-7361T', serialNumber: 'BP-4F2A-009318' })
    ).resolves.toBe(false);
    await expect(
      registry.isDeviceOwned(USER, { model: 'SC-330', serialNumber: 'SC330-118842' })
    ).resolves.toBe(false);
  });
});
