import { randomUUID } from 'node:crypto';

import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

import { contentHash } from './keys.js';
import type { MeasurementSubmission } from './submission.js';

/**
 * Audit-log entry for one ingested submission. Metadata only — deliberately
 * no measurement values and no serial numbers (§4: nothing sensitive in logs).
 */
export interface SubmissionAuditEntry {
  at: string;
  appId: string;
  measurementCount: number;
  contentHashes: string[];
}

/** Audit port: where ingest events are recorded. Swappable like auth. */
export interface AuditLog {
  recordSubmission(entry: SubmissionAuditEntry): Promise<void>;
}

export function submissionAuditEntry(
  appId: string,
  submission: MeasurementSubmission,
  at: Date = new Date()
): SubmissionAuditEntry {
  return {
    at: at.toISOString(),
    appId,
    measurementCount: submission.measurements.length,
    contentHashes: submission.measurements.map(contentHash),
  };
}

/** Writes one JSON object per submission under a date-partitioned prefix. */
export class S3AuditLog implements AuditLog {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly prefix = 'audit/submissions/'
  ) {}

  async recordSubmission(entry: SubmissionAuditEntry): Promise<void> {
    const date = entry.at.slice(0, 10); // yyyy-mm-dd
    const key = `${this.prefix}${date}/${entry.appId}/${randomUUID()}.json`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: JSON.stringify(entry),
        ContentType: 'application/json',
      })
    );
  }
}

/** No-op when no bucket is configured (local dev, tests). */
export class NoopAuditLog implements AuditLog {
  async recordSubmission(_entry: SubmissionAuditEntry): Promise<void> {}
}
