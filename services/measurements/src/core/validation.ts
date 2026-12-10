import type { MeasurementSubmission, MeasurementType, SubmittedMeasurement } from './submission.js';

export class ValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid submission: ${problems.join('; ')}`);
    this.name = 'ValidationError';
  }
}

const MEASUREMENT_TYPES: readonly MeasurementType[] = ['blood_pressure', 'body_mass'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseTakenAt(value: unknown, problems: string[]): string | undefined {
  if (!isNonEmptyString(value)) {
    problems.push('takenAt must be a non-empty ISO date-time string');
    return undefined;
  }
  if (Number.isNaN(new Date(value).getTime())) {
    problems.push(`takenAt "${value}" is not a parseable date-time`);
    return undefined;
  }
  return value;
}

function validateValues(
  type: MeasurementType,
  values: unknown,
  problems: string[]
): SubmittedMeasurement['values'] | undefined {
  if (!isRecord(values)) {
    problems.push('values must be an object');
    return undefined;
  }
  const start = problems.length;
  if (type === 'blood_pressure') {
    const { systolic_mmhg, diastolic_mmhg, pulse_bpm, irregular_heartbeat } = values;
    if (!isFiniteNumber(systolic_mmhg) || systolic_mmhg < 50 || systolic_mmhg > 300) {
      problems.push('values.systolic_mmhg must be a number in [50, 300]');
    }
    if (!isFiniteNumber(diastolic_mmhg) || diastolic_mmhg < 20 || diastolic_mmhg > 200) {
      problems.push('values.diastolic_mmhg must be a number in [20, 200]');
    }
    if (!isFiniteNumber(pulse_bpm) || pulse_bpm < 20 || pulse_bpm > 250) {
      problems.push('values.pulse_bpm must be a number in [20, 250]');
    }
    if (irregular_heartbeat !== undefined && typeof irregular_heartbeat !== 'boolean') {
      problems.push('values.irregular_heartbeat must be a boolean when present');
    }
    if (problems.length > start) return undefined;
    return {
      systolic_mmhg: systolic_mmhg as number,
      diastolic_mmhg: diastolic_mmhg as number,
      pulse_bpm: pulse_bpm as number,
      ...(irregular_heartbeat !== undefined ? { irregular_heartbeat: irregular_heartbeat as boolean } : {}),
    };
  }
  const { body_mass_g, impedance_ohm } = values;
  if (!isFiniteNumber(body_mass_g) || !Number.isInteger(body_mass_g) || body_mass_g < 1000 || body_mass_g > 500_000) {
    problems.push('values.body_mass_g must be an integer in grams within [1000, 500000]');
  }
  if (impedance_ohm !== undefined && (!isFiniteNumber(impedance_ohm) || !Number.isInteger(impedance_ohm) || impedance_ohm < 0)) {
    problems.push('values.impedance_ohm must be a non-negative integer when present (0 = failed)');
  }
  if (problems.length > start) return undefined;
  return {
    body_mass_g: body_mass_g as number,
    ...(impedance_ohm !== undefined ? { impedance_ohm: impedance_ohm as number } : {}),
  };
}

/**
 * Validates an untyped request body against the ingest contract in
 * openapi.yaml. Throws ValidationError listing every problem found.
 */
export function validateSubmission(input: unknown): MeasurementSubmission {
  const problems: string[] = [];
  if (!isRecord(input)) throw new ValidationError(['body must be a JSON object']);

  const { device, measurements } = input;
  if (!isRecord(device) || !isNonEmptyString(device.model) || !isNonEmptyString(device.serialNumber)) {
    problems.push('device must have non-empty model and serialNumber strings');
  }
  if (!Array.isArray(measurements) || measurements.length === 0) {
    problems.push('measurements must be a non-empty array');
  }

  const validMeasurements: SubmittedMeasurement[] = [];
  if (Array.isArray(measurements)) {
    measurements.forEach((raw, index) => {
      const before = problems.length;
      if (!isRecord(raw)) {
        problems.push(`measurements[${index}] must be an object`);
        return;
      }
      const type = raw.type;
      if (typeof type !== 'string' || !MEASUREMENT_TYPES.includes(type as MeasurementType)) {
        problems.push(`measurements[${index}].type must be one of ${MEASUREMENT_TYPES.join(', ')}`);
        return;
      }
      const takenAt = parseTakenAt(raw.takenAt, problems);
      const values = validateValues(type as MeasurementType, raw.values, problems);
      if (takenAt === undefined || values === undefined || problems.length > before) return;
      validMeasurements.push({ type: type as MeasurementType, takenAt, values } as SubmittedMeasurement);
    });
  }

  if (problems.length > 0 || !isRecord(device)) throw new ValidationError(problems);
  return {
    device: { model: device.model as string, serialNumber: device.serialNumber as string },
    measurements: validMeasurements,
  };
}
