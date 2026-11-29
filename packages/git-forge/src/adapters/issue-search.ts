import { GitForgeError } from '../core/errors.js';
import type { HttpResponse } from '../core/http.js';
import { positiveDecimal } from '../core/issue-number.js';
import {
  collectPages,
  DEFAULT_PER_PAGE,
  normalizeMaxPages,
  searchPageEvidence,
} from '../core/paginate.js';
import type { Issue, SearchIssuesParams } from '../core/types.js';
import { issueSearchRow } from './issue-identity.js';
import type { AdapterCtx } from './types.js';
import { objectRow, requireCompleted } from './write-confirmation.js';

type MapIssue = (owner: string, repo: string, raw: unknown) => Issue;

/** Both v5 providers search a repository endpoint and return ordinary paginated arrays. */
export async function searchRepoIssues(
  ctx: AdapterCtx,
  params: SearchIssuesParams,
  keywordParam: 'q' | 'search',
  mapIssue: MapIssue,
): Promise<Issue[]> {
  const { owner, repo, query } = params;
  const maxPages = normalizeMaxPages(params.maxPages);
  const seen = new Set<string>();
  let expected: bigint | undefined;
  let last: HttpResponse | undefined;
  let conflict: GitForgeError | undefined;
  const results = await collectPages(
    ctx.http,
    { method: 'GET', path: '/repos/{owner}/{repo}/issues', pathParams: { owner, repo } },
    {
      maxPages,
      requireComplete: true,
      query: { [keywordParam]: query.trim(), state: 'all' },
      selectItems: (raw, { page, response }) => {
        if (response.status !== 200 || !Array.isArray(raw))
          throw ctx.http.invalidResponse(response, 'Expected an Issue search result array');
        last = response;
        for (const header of ['total_count', 'x-total-count']) {
          const value = response.headers.get(header)?.trim();
          if (!value || !/^\d+$/.test(value)) continue;
          const count = BigInt(value);
          expected ??= count;
          if (count !== expected)
            conflict ??= ctx.http.invalidResponse(
              response,
              'Conflicting Issue search total counts',
            );
        }
        const items = raw.map((row: unknown) =>
          mapIssue(owner, repo, issueSearchRow(ctx, response, row, params)),
        );
        for (const issue of items) {
          if (seen.has(issue.number))
            conflict ??= ctx.http.invalidResponse(
              response,
              'Duplicate Issue number in search results',
            );
          seen.add(issue.number);
        }
        if (
          expected !== undefined &&
          (BigInt(seen.size) > expected || (items.length === 0 && BigInt(seen.size) < expected))
        )
          conflict ??= ctx.http.invalidResponse(
            response,
            'Issue search page disagrees with the reported count',
          );
        // At the last allowed page, let the strict collector report truncation first.
        if (conflict && page < maxPages) throw conflict;
        return items;
      },
      keyOf: (issue) => issue.number,
    },
  );
  if (conflict) throw conflict;
  if (last && expected !== undefined && BigInt(results.length) !== expected)
    throw ctx.http.invalidResponse(last, 'Issue search results do not match the reported count');
  return results;
}

function githubQuery({ owner, repo, query }: SearchIssuesParams): string {
  const words = query.trim().split(/\s+/u);
  return `repo:${owner}/${repo} is:issue in:title,body ${words.map((word) => `"${word}"`).join(' ')}`;
}

/** GitHub search is global and reports a total, rather than an ordinary list. */
export async function searchGitHubIssues(
  ctx: AdapterCtx,
  params: SearchIssuesParams,
  headers: Readonly<Record<string, string>>,
  mapIssue: MapIssue,
): Promise<Issue[]> {
  const { owner, repo } = params;
  const q = githubQuery(params);
  const maxPages = normalizeMaxPages(params.maxPages);
  const issues = new Map<number, Issue>();
  let expected: number | undefined;
  let requiredPage = 1;
  for (let page = 1; page <= maxPages; page++) {
    const response = await ctx.http.request<unknown>({
      method: 'GET',
      path: '/search/issues',
      headers,
      query: { q, page, per_page: DEFAULT_PER_PAGE },
    });
    requireCompleted(ctx.http, response);
    const body = objectRow(response.json);
    const total = body?.total_count;
    if (
      response.status !== 200 ||
      !body ||
      body.incomplete_results !== false ||
      !Array.isArray(body.items) ||
      body.items.length > DEFAULT_PER_PAGE ||
      typeof total !== 'number' ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      (expected !== undefined && total !== expected)
    )
      throw ctx.http.invalidResponse(
        response,
        'Incomplete, invalid or changing GitHub Issue search results',
      );
    if (total > 1000)
      throw new GitForgeError({
        code: 'PAGINATION_LIMIT',
        provider: 'github',
        message: 'GitHub search can return at most 1000 results; narrow the keywords.',
      });
    expected = total;
    for (const raw of body.items as unknown[]) {
      const row = issueSearchRow(ctx, response, raw, params);
      const number = positiveDecimal(row.number);
      if (number === undefined || issues.has(number))
        throw ctx.http.invalidResponse(
          response,
          'Invalid or duplicate GitHub Issue number in search results',
        );
      issues.set(number, mapIssue(owner, repo, row));
    }
    const evidence = searchPageEvidence(response.headers, page);
    requiredPage = Math.max(requiredPage, evidence.minPage);
    if (issues.size === total && page >= requiredPage) return [...issues.values()];
    if (issues.size >= total || body.items.length === 0 || evidence.terminal)
      throw ctx.http.invalidResponse(response, 'GitHub search pages disagree with total_count');
  }
  throw new GitForgeError({
    code: 'PAGINATION_LIMIT',
    provider: 'github',
    message: `GitHub Issue search is not complete within maxPages=${maxPages}.`,
  });
}
