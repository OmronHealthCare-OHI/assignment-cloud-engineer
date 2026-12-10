import { ValidationError, type MeasurementType } from '../../core/index.js';
import type { ApiEvent, ApiResponse } from '../../core/http.js';
import { json } from '../../core/http.js';
import type { Service } from '../../core/service.js';

const TYPES: readonly MeasurementType[] = ['blood_pressure', 'body_mass'];

function parseRangeParam(event: ApiEvent, name: 'type' | 'from' | 'to'): string {
  const value = event.queryStringParameters?.[name];
  if (!value) throw new ValidationError([`missing required query parameter: ${name}`]);
  return value;
}

/**
 * GET /measurements?type&from&to — retrieve the caller's measurements of one
 * type over a time range. Scoped to the verified user by the table's pk.
 */
export async function handleGet(event: ApiEvent, service: Service): Promise<ApiResponse> {
  const appId = service.identity.verify(event);

  const type = parseRangeParam(event, 'type');
  if (!TYPES.includes(type as MeasurementType)) {
    throw new ValidationError([`type must be one of ${TYPES.join(', ')}`]);
  }

  const fromRaw = parseRangeParam(event, 'from');
  const toRaw = parseRangeParam(event, 'to');
  const from = new Date(fromRaw);
  const to = new Date(toRaw);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new ValidationError(['from and to must be valid date-time values']);
  }
  if (from > to) {
    throw new ValidationError(['from must not be after to']);
  }

  const items = await service.measurements.findByTypeAndRange(appId, type as MeasurementType, from, to);
  return json(200, items);
}
