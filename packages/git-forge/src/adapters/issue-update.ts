import type { HttpClient, HttpResponse } from '../core/http.js';
import type { NativeId, UpdateIssueInput } from '../core/types.js';
import { objectRow, requireCompleted } from './write-confirmation.js';

/** Never take an AtomGit title from another issue or from a mapper's empty default. */
export function issueForUpdate(
  http: HttpClient,
  response: HttpResponse,
  number: NativeId,
): Record<string, unknown> & { title: string } {
  requireCompleted(http, response);
  const row = objectRow(response.json);
  const id = row?.number;
  if (
    response.status !== 200 ||
    !row ||
    (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) ||
    String(id) !== String(number) ||
    'pull_request' in row ||
    typeof row.title !== 'string' ||
    !row.title.trim()
  )
    throw http.invalidResponse(response, 'Expected the requested Issue and its nonempty title');
  return { ...row, title: row.title };
}

/** Check native state, closure reason and submitted fields BEFORE normalizers can fold or default them. */
export function confirmIssueUpdate(
  http: HttpClient,
  response: HttpResponse,
  p: UpdateIssueInput,
): unknown {
  const row = issueForUpdate(http, response, p.number);
  const states =
    http.provider === 'gitee' ? ['open', 'progressing', 'closed', 'rejected'] : ['open', 'closed'];
  if (
    typeof row.state !== 'string' ||
    !states.includes(row.state) ||
    (p.state !== undefined && row.state !== p.state) ||
    (p.state_reason !== undefined && row.state_reason !== p.state_reason) ||
    (p.title !== undefined && row.title !== p.title) ||
    (p.body !== undefined && row.body !== p.body && !(p.body === '' && row.body === null)) ||
    (p.milestone !== undefined && objectRow(row.milestone)?.number !== p.milestone)
  )
    throw http.invalidResponse(response, 'Issue response does not confirm the submitted changes');
  if (!Array.isArray(row.labels))
    throw http.invalidResponse(response, 'Issue response has no reliable label set');
  const names = row.labels.map((label: unknown) =>
    typeof label === 'string' ? label : objectRow(label)?.name,
  );
  if (names.some((name) => typeof name !== 'string' || !name.trim()))
    throw http.invalidResponse(response, 'Invalid Issue label identity');
  if (p.labels !== undefined) {
    const actual = new Set(names);
    if (
      actual.size !== names.length ||
      actual.size !== p.labels.length ||
      !p.labels.every((n) => actual.has(n))
    )
      throw http.invalidResponse(
        response,
        'Issue response did not confirm the complete target label set',
      );
  }
  return row;
}
