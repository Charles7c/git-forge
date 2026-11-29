import { positiveDecimal } from '../core/issue-number.js';
import type { HttpResponse } from '../core/http.js';
import type { GetIssueParams, Provider } from '../core/types.js';
import type { AdapterCtx } from './types.js';
import { isKnownIssueState } from './issues.js';
import { repoTail, sameRepoSegment } from './repo-links.js';
import { objectRow, requireCompleted } from './write-confirmation.js';

function sameNumber(provider: Provider, actual: unknown, expected: string | number): boolean {
  if (provider === 'github') {
    const n = positiveDecimal(expected);
    return n !== undefined && positiveDecimal(actual) === n;
  }
  return (
    (typeof actual === 'string' ||
      (typeof actual === 'number' && Number.isSafeInteger(actual) && actual > 0)) &&
    String(actual) === String(expected)
  );
}

/** Verify the native Issue and every supplied self/repository identity before using a title or acknowledging a write. */
export function issueForUpdate(
  ctx: AdapterCtx,
  response: HttpResponse,
  p: GetIssueParams,
  options: { githubPreflight?: boolean; verifiedId?: number } = {},
): Record<string, unknown> & { title: string } {
  return verifyIssueRow(ctx, response, response.json, p, options);
}

/** Check every supplied identity, even on a repository-scoped search endpoint. */
export function issueSearchRow(
  ctx: AdapterCtx,
  response: HttpResponse,
  raw: unknown,
  ref: Pick<GetIssueParams, 'owner' | 'repo'>,
): Record<string, unknown> {
  const row = objectRow(raw);
  const number = row?.number;
  if (
    !row ||
    (!(typeof number === 'string' && number.trim() !== '' && number === number.trim()) &&
      !(typeof number === 'number' && Number.isSafeInteger(number) && number > 0)) ||
    'merge_request' in row ||
    ('head' in row && 'base' in row)
  )
    throw ctx.http.invalidResponse(response, 'Invalid Issue search entry');
  return verifyIssueRow(ctx, response, row, { ...ref, number }, { search: true });
}

function verifyIssueRow(
  ctx: AdapterCtx,
  response: HttpResponse,
  raw: unknown,
  p: GetIssueParams,
  options: { githubPreflight?: boolean; verifiedId?: number; search?: boolean },
): Record<string, unknown> & { title: string } {
  const http = ctx.http,
    provider = http.provider;
  requireCompleted(http, { ...response, json: raw });
  const row = objectRow(raw);
  function reject(): never {
    throw http.invalidResponse(
      response,
      'Unverified or conflicting Issue identity, repository or title',
    );
  }
  if (
    response.status !== 200 ||
    !row ||
    !sameNumber(provider, row.number, p.number) ||
    !isKnownIssueState(provider, row.state) ||
    'pull_request' in row ||
    typeof row.title !== 'string' ||
    !row.title.trim()
  )
    reject();
  // Only GitHub search is global; the others already identify the repo in the request path.
  let scope = options.search === true && provider !== 'github',
    ordinaryIssueWebLink = false;
  function checkLink(link: unknown, view: 'api' | 'web', entity: 'issue' | 'repo'): void {
    if (link === undefined || link === null) return;
    let path = repoTail(ctx, p, link, view, true);
    if (
      entity === 'repo' &&
      view === 'web' &&
      provider === 'gitee' &&
      typeof link === 'string' &&
      link.endsWith('.git') &&
      path !== ''
    )
      path = repoTail(ctx, p, link.slice(0, -4), view, true);
    if (entity === 'repo') {
      if (path !== '') reject();
    } else {
      const prefix =
        provider === 'atomgit' && view === 'web' && path?.startsWith('-/issues/')
          ? '-/issues/'
          : 'issues/';
      if (!path?.startsWith(prefix)) reject();
      const num = path.slice(prefix.length);
      if (
        provider === 'github'
          ? !sameNumber(provider, num, p.number)
          : num !== encodeURIComponent(String(p.number))
      )
        reject();
      if (view === 'web') ordinaryIssueWebLink = true;
    }
    scope = true;
  }
  checkLink(row.url, 'api', 'issue');
  checkLink(row.html_url, 'web', 'issue');
  if (options.search) checkLink(row.web_url, 'web', 'issue');
  checkLink(row.repository_url, 'api', 'repo');
  if (row.repository !== undefined && row.repository !== null) {
    const repo = objectRow(row.repository);
    if (!repo) reject();
    if (repo.full_name !== undefined && repo.full_name !== null) {
      if (typeof repo.full_name !== 'string') reject();
      const parts = repo.full_name.split(provider === 'atomgit' ? /[ \t]*\/[ \t]*/ : '/');
      if (
        parts.length !== 2 ||
        !sameRepoSegment(provider, parts[0], p.owner) ||
        !sameRepoSegment(provider, parts[1], p.repo)
      )
        reject();
      scope = true;
    }
    const slug = provider === 'github' ? repo.name : repo.path;
    const owner =
      provider === 'github' ? objectRow(repo.owner)?.login : objectRow(repo.namespace)?.path;
    if (slug !== null && slug !== undefined && !sameRepoSegment(provider, slug, p.repo)) reject();
    if (owner !== null && owner !== undefined && !sameRepoSegment(provider, owner, p.owner))
      reject();
    if (slug !== null && slug !== undefined && owner !== null && owner !== undefined) scope = true;
    checkLink(repo.url, 'api', 'repo');
    checkLink(repo.html_url, 'web', 'repo');
    checkLink(repo.web_url, 'web', 'repo');
  }
  if (options.verifiedId !== undefined && row.id !== undefined) {
    if (positiveDecimal(row.id) !== options.verifiedId) reject();
    if (provider === 'github') scope = true;
  }
  // The Issues endpoint can also return PRs. A sparse/error document without a PR marker is not evidence of an ordinary Issue.
  if (
    !scope ||
    (options.githubPreflight && (!ordinaryIssueWebLink || positiveDecimal(row.id) === undefined))
  )
    reject();
  return { ...row, title: row.title };
}
