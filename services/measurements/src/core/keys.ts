import { createHash } from 'node:crypto';

import type { MeasurementSubmission, SubmittedMeasurement } from './submission.js';

/** deviceId = "<model>#<serialNumber>" — the registry identity of a device. */
export function deviceId(device: { model: string; serialNumber: string }): string {
  return `${device.model}#${device.serialNumber}`;
}

/** Normalize optional fields so the same reading always hashes identically. */
function canonicalize(measurement: SubmittedMeasurement): string {
  const takenAtUtc = new Date(measurement.takenAt).toISOString();
  const values =
    measurement.type === 'blood_pressure'
      ? {
          systolic_mmhg: measurement.values.systolic_mmhg,
          diastolic_mmhg: measurement.values.diastolic_mmhg,
          pulse_bpm: measurement.values.pulse_bpm,
          irregular_heartbeat: measurement.values.irregular_heartbeat ?? false,
        }
      : {
          body_mass_g: measurement.values.body_mass_g,
          impedance_ohm: measurement.values.impedance_ohm ?? 0,
        };
  return JSON.stringify({ type: measurement.type, takenAtUtc, values });
}

/** Short content hash — the idempotency identity of a measurement. */
export function contentHash(measurement: SubmittedMeasurement): string {
  return createHash('sha256').update(canonicalize(measurement)).digest('hex').slice(0, 16);
}

export interface MeasurementKeys {
  /** Partition key: the verified user. */
  pk: string;
  /**
   * Sort key: "<type>#<takenAtUtc>#<deviceId>#<contentHash>". The hash tail
   * makes a retried push overwrite the identical item (idempotent write) and
   * keeps two different readings at the same takenAt from colliding.
   */
  sk: string;
}

export function measurementKeys(
  appId: string,
  submission: MeasurementSubmission,
  measurement: SubmittedMeasurement
): MeasurementKeys {
  const takenAtUtc = new Date(measurement.takenAt).toISOString();
  return {
    pk: appId,
    sk: `${measurement.type}#${takenAtUtc}#${deviceId(submission.device)}#${contentHash(measurement)}`,
  };
}

/** Range bounds for the retrieval query on the sort key. */
export function rangeBounds(type: string, from: Date, to: Date): { fromSk: string; toSk: string } {
  return {
    fromSk: `${type}#${from.toISOString()}`,
    toSk: `${type}#${to.toISOString()}�`,
  };
}
