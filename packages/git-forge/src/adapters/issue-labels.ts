import type { HttpClient, HttpRequestSpec } from '../core/http.js';
import { GitForgeError, invalidArgumentError, unsupportedCapabilityError } from '../core/errors.js';
import { MAX_PAGES_LIMIT } from '../core/paginate.js';
import type { UpdateIssueInput } from '../core/types.js';
import { catalogRows } from './labels.js';
import { objectRow } from './write-confirmation.js';

/** Validate every target against the complete repository catalog, never merge with Issue labels.
 * GitHub accepts ID references: using only IDs avoids implicitly defining a missing label by name.
 * The other platforms only accept CSV names; the caller must check the confirmed replacement. */
export async function issueLabelPayload(
  http: HttpClient,
  p: UpdateIssueInput,
  headers?: HttpRequestSpec['headers'],
): Promise<string | { id: number }[] | undefined> {
  if (p.state === 'progressing' && http.provider !== 'gitee')
    throw unsupportedCapabilityError(http.provider, 'issues.update.progressing');
  if (p.state_reason !== undefined && http.provider !== 'github')
    throw unsupportedCapabilityError(http.provider, 'issues.update.stateReason');
  if (p.status !== undefined && http.provider !== 'github')
    throw unsupportedCapabilityError(http.provider, 'issues.update.status');
  const labels = p.labels;
  if (labels === undefined) return undefined;
  if (labels.length === 0) {
    if (http.provider !== 'github')
      throw unsupportedCapabilityError(http.provider, 'issues.update.clearLabels');
    return [];
  }
  if (http.provider !== 'github') {
    if (labels.some((n) => n.includes(',')))
      throw unsupportedCapabilityError(http.provider, 'issues.update.commaLabel');
    if (labels.some((n) => Array.from(n).length < 2 || Array.from(n).length > 20 || n.trim() !== n))
      throw invalidArgumentError(
        'Native CSV labels must have 2–20 characters and no surrounding whitespace',
        http.provider,
      );
  }
  const names = new Set(labels);
  if (names.size !== labels.length)
    throw invalidArgumentError('Duplicate Issue label targets', http.provider);
  const found = new Set<string>(),
    ids = new Map<string, number>(),
    owners = new Map<number, string>();
  await catalogRows(
    http,
    { owner: p.owner, repo: p.repo, maxPages: MAX_PAGES_LIMIT, requireComplete: true },
    headers,
    (raw, response) => {
      const row = objectRow(raw)!;
      const name = row.name as string;
      if (names.has(name)) found.add(name);
      if (http.provider !== 'github') return;
      const id = row.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
        if (names.has(name))
          throw http.invalidResponse(response, 'Target GitHub label has no usable ID');
        return;
      }
      if ((owners.has(id) && owners.get(id) !== name) || (ids.has(name) && ids.get(name) !== id))
        throw http.invalidResponse(
          response,
          'Conflicting GitHub label identities across catalog pages',
        );
      owners.set(id, name);
      ids.set(name, id);
    },
  );
  if (found.size !== names.size)
    throw new GitForgeError({
      provider: http.provider,
      code: 'NOT_FOUND',
      capability: 'issues.update',
      message:
        'Requested label is absent from the complete repository catalog; use exact catalog spelling',
    });
  return http.provider === 'github'
    ? labels.map((name) => ({ id: ids.get(name)! }))
    : labels.join(',');
}
