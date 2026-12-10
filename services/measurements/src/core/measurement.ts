import type {
  BloodPressureMeasurement,
  BodyMassMeasurement,
  MeasurementType,
} from './submission.js';

export type MeasurementValues =
  | BloodPressureMeasurement['values']
  | BodyMassMeasurement['values'];

/**
 * The canonical measurement shape — the read-side counterpart of the table
 * design. Mirrors the submission shape minus batching, so app-side handling
 * stays trivial. This is the `Measurement` schema written back into
 * openapi.yaml.
 */
export interface Measurement {
  device: {
    model: string;
    serialNumber: string;
  };
  type: MeasurementType;
  /** When the device took the reading (device-local offset preserved). */
  takenAt: string;
  values: MeasurementValues;
}
