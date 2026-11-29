import type { HttpClient, HttpResponse } from '../core/http.js';
import type { UpdatePullRequestParams } from '../core/types.js';

/** A resource/receipt must be a JSON object, not an array or a coerced primitive. */
export function objectRow(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Reject contrary evidence even when a proxy or platform uses a successful HTTP status. */
export function requireCompleted(http: HttpClient, response: HttpResponse): void {
  const r = objectRow(response.json);
  if (
    (response.status !== 200 && response.status !== 204) ||
    (r && ('error' in r || 'errors' in r || r.pending === true || r.success === false))
  ) {
    throw http.invalidResponse(
      response,
      'Expected a completed operation, not a pending or error response',
    );
  }
}

/** Compare submitted fields against raw provider data before a mapper can default missing values. */
export function requirePullEdits(
  http: HttpClient,
  response: HttpResponse,
  p: UpdatePullRequestParams,
): void {
  requireCompleted(http, response);
  const row = objectRow(response.json);
  if (
    !row ||
    (p.title !== undefined && row.title !== p.title) ||
    (p.state !== undefined && row.state !== p.state) ||
    (p.body !== undefined && row.body !== p.body && !(p.body === '' && row.body === null))
  ) {
    throw http.invalidResponse(
      response,
      'Pull request response does not confirm the submitted fields',
    );
  }
}
