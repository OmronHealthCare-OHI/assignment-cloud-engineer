import { BatchWriteCommand, QueryCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

import type { Measurement } from './measurement.js';
import { deviceId, measurementKeys, rangeBounds } from './keys.js';
import type { MeasurementSubmission, MeasurementType } from './submission.js';

export type { Measurement } from './measurement.js';

/**
 * The storage boundary of the service. The two operations mirror the API
 * perimeter, scoped to the verified caller: every read and write is confined
 * to the caller's partition (pk = appId).
 */
export interface MeasurementRepository {
  storeSubmission(appId: string, submission: MeasurementSubmission): Promise<void>;
  findByTypeAndRange(
    appId: string,
    type: MeasurementType,
    from: Date,
    to: Date
  ): Promise<Measurement[]>;
}

const BATCH_WRITE_LIMIT = 25; // DynamoDB BatchWriteItem limit

/**
 * Key construction on write, query shape on read. See
 * infrastructure/measurement-storage.tf for the table design this implements.
 */
export class DynamoDbMeasurementRepository implements MeasurementRepository {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly tableName: string
  ) {}

  async storeSubmission(appId: string, submission: MeasurementSubmission): Promise<void> {
    // One item per measurement. Dedupe within the submission in memory
    // (BatchWriteItem rejects duplicate keys in one batch); cross-submission
    // duplicates are absorbed by the contentHash in the sk — the put
    // overwrites the identical item, so retries and re-syncs are idempotent.
    const items = new Map<string, Record<string, unknown>>();
    for (const measurement of submission.measurements) {
      const keys = measurementKeys(appId, submission, measurement);
      if (items.has(keys.sk)) continue;
      items.set(keys.sk, {
        ...keys,
        device: submission.device,
        deviceId: deviceId(submission.device),
        type: measurement.type,
        takenAt: measurement.takenAt,
        takenAtUtc: new Date(measurement.takenAt).toISOString(),
        values: measurement.values,
      });
    }

    const all = [...items.values()];
    for (let i = 0; i < all.length; i += BATCH_WRITE_LIMIT) {
      const chunk = all.slice(i, i + BATCH_WRITE_LIMIT);
      await this.client.send(
        new BatchWriteCommand({
          RequestItems: {
            [this.tableName]: chunk.map((Item) => ({ PutRequest: { Item } })),
          },
        })
      );
    }
  }

  async findByTypeAndRange(
    appId: string,
    type: MeasurementType,
    from: Date,
    to: Date
  ): Promise<Measurement[]> {
    const { fromSk, toSk } = rangeBounds(type, from, to);
    const results: Measurement[] = [];

    // Page through the range query; the sk tail (deviceId#contentHash) never
    // disturbs the BETWEEN ordering, so no GSI and no filter is needed.
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const response = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk AND sk BETWEEN :fromSk AND :toSk',
          ExpressionAttributeValues: {
            ':pk': appId,
            ':fromSk': fromSk,
            ':toSk': toSk,
          },
          ExclusiveStartKey,
        })
      );
      for (const item of response.Items ?? []) {
        // Strip storage internals; the API shape is device/type/takenAt/values.
        const { pk: _pk, sk: _sk, takenAtUtc: _takenAtUtc, deviceId: _deviceId, ...measurement } = item;
        results.push(measurement as unknown as Measurement);
      }
      ExclusiveStartKey = response.LastEvaluatedKey;
    } while (ExclusiveStartKey !== undefined);

    return results;
  }
}
