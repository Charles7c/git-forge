import { issueForUpdate } from './issue-identity.js';
import type { AdapterCtx } from './types.js';
import type { HttpResponse } from '../core/http.js';
import type { UpdateIssueInput } from '../core/types.js';
import { objectRow } from './write-confirmation.js';

/** Check native state, closure reason and submitted fields BEFORE normalizers can fold or default them. */
export function confirmIssueUpdate(
  ctx: AdapterCtx,
  response: HttpResponse,
  p: UpdateIssueInput,
  proof: { verifiedId?: number; labelIds?: readonly { id: number }[] } = {},
): unknown {
  const http = ctx.http;
  const row = issueForUpdate(ctx, response, p, proof);
  if (
    (p.state !== undefined &&
      (http.provider === 'atomgit' && row.state === 'opened' ? 'open' : row.state) !== p.state) ||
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
    if (proof.labelIds) {
      const expected = new Map(p.labels.map((name, i) => [name, proof.labelIds?.[i]?.id]));
      for (const label of row.labels) {
        const obj = objectRow(label);
        if (
          obj &&
          'id' in obj &&
          (typeof obj.name !== 'string' ||
            typeof obj.id !== 'number' ||
            obj.id !== expected.get(obj.name))
        )
          throw http.invalidResponse(
            response,
            'Issue label ID conflicts with the selected repository label',
          );
      }
    }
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
