import type { HttpClient, HttpRequestSpec } from '../core/http.js';

/** A 202 acknowledges receipt, not deletion; the facade must not report it as completed. */
export async function deleteResource(
  http: HttpClient,
  address: Pick<HttpRequestSpec, 'path' | 'pathParams' | 'headers'>,
): Promise<void> {
  const response = await http.request({ ...address, method: 'DELETE', allowEmptyOk: true });
  if (response.status !== 200 && response.status !== 204) {
    throw http.invalidResponse(response, 'Expected confirmation of deletion (200 or 204)');
  }
}
