import { GetCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

import { deviceId } from './keys.js';

/**
 * The user → device registry port. The ownership check on both API operations
 * goes through this interface, so the registry implementation (or the whole
 * check) can be swapped or disabled without touching the handlers.
 */
export interface DeviceRegistry {
  isDeviceOwned(appId: string, device: { model: string; serialNumber: string }): Promise<boolean>;
}

/** Registry backed by the `devices` table: pk = appId, sk = deviceId. */
export class DynamoDbDeviceRegistry implements DeviceRegistry {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly tableName: string
  ) {}

  async isDeviceOwned(
    appId: string,
    device: { model: string; serialNumber: string }
  ): Promise<boolean> {
    const response = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: appId, sk: deviceId(device) },
      })
    );
    return response.Item !== undefined;
  }
}
