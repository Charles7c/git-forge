import type { HttpClient, HttpRequestSpec } from '../core/http.js';

import { objectRow, requireCompleted } from './write-confirmation.js';

/** A 202 acknowledges receipt, not deletion; the facade must not report it as completed. */
export async function deleteResource(
  http: HttpClient,
  address: Pick<HttpRequestSpec, 'path' | 'pathParams' | 'headers'>,
): Promise<void> {
  const response = await http.request({ ...address, method: 'DELETE', allowEmptyOk: true });
  requireCompleted(http, response);
  const receipt = objectRow(response.json);
  if (response.json !== undefined && (!receipt || Object.keys(receipt).length !== 0)) {
    throw http.invalidResponse(response, 'Expected an empty deletion acknowledgement');
  }
}
