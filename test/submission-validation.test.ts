import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { validateSubmission, ValidationError } from '../services/measurements/src/core/index.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), 'fixtures', name), 'utf-8'));
}

describe('validateSubmission', () => {
  it('accepts all provided fixtures', () => {
    for (const name of [
      'app-submission-blood-pressure.json',
      'app-submission-blood-pressure-resync.json',
      'app-submission-blood-pressure-diff-serial.json',
      'app-submission-blood-pressure-new-value.json',
      'app-submission-body-mass.json',
      'app-submission-body-mass-resync.json',
    ]) {
      expect(() => validateSubmission(fixture(name))).not.toThrow();
    }
  });

  it('accepts unknown extra fields in values (ingests fine, field is ignored)', () => {
    const body = fixture('app-submission-blood-pressure-new-value.json');
    const result = validateSubmission(body);
    expect(result.measurements[0]?.values).toEqual({
      systolic_mmhg: 128,
      diastolic_mmhg: 84,
      pulse_bpm: 71,
      irregular_heartbeat: false,
    });
  });

  it('rejects a non-object body', () => {
    expect(() => validateSubmission('nope')).toThrow(ValidationError);
  });

  it('rejects a submission without a device', () => {
    const body = fixture('app-submission-body-mass.json') as Record<string, unknown>;
    delete body.device;
    expect(() => validateSubmission(body)).toThrow(/device/);
  });

  it('rejects an empty measurements array', () => {
    const body = { device: { model: 'SC-330', serialNumber: 'SC330-118842' }, measurements: [] };
    expect(() => validateSubmission(body)).toThrow(/measurements/);
  });

  it('rejects an unknown measurement type', () => {
    const body = {
      device: { model: 'SC-330', serialNumber: 'SC330-118842' },
      measurements: [{ type: 'heart_rate', takenAt: '2026-08-25T07:34:35Z', values: {} }],
    };
    expect(() => validateSubmission(body)).toThrow(/type/);
  });

  it('rejects an unparseable takenAt', () => {
    const body = {
      device: { model: 'SC-330', serialNumber: 'SC330-118842' },
      measurements: [{ type: 'body_mass', takenAt: 'not-a-date', values: { body_mass_g: 82400 } }],
    };
    expect(() => validateSubmission(body)).toThrow(/takenAt/);
  });

  it('rejects out-of-range values', () => {
    const body = {
      device: { model: 'HEM-7361T', serialNumber: 'BP-4F2A-009318' },
      measurements: [
        {
          type: 'blood_pressure',
          takenAt: '2026-08-25T21:18:03+02:00',
          values: { systolic_mmhg: 9999, diastolic_mmhg: 88, pulse_bpm: 76 },
        },
      ],
    };
    expect(() => validateSubmission(body)).toThrow(/systolic/);
  });
});
