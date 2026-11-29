import type { HttpRequestSpec, HttpResponse } from '../core/http.js';
import { collectPages, MAX_PAGES_LIMIT } from '../core/paginate.js';
import type { GetPullRequestCommentParams, ListCommentsParams, RepoRef } from '../core/types.js';
import type { AdapterCtx } from './types.js';
import { objectRow, requireCompleted } from './write-confirmation.js';

export type CommentKey = GetPullRequestCommentParams;
type Row = Record<string, unknown>;

function present(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** Decimal IDs only: never coerce an exponent, a boolean or a rounded identity. */
export function positiveId(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function repoPrefix(ctx: AdapterCtx, p: RepoRef): string {
  const api = new URL(ctx.http.baseUrl);
  return `${api.origin}${api.pathname.replace(/\/$/, '')}/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}`;
}

/** Extract only a canonical same-repository number. Never follow an upstream URL. */
function numberFromLink(value: unknown, prefix: string): number | undefined {
  if (typeof value !== 'string' || !value.startsWith(prefix + '/')) return undefined;
  const number = positiveId(value.slice(prefix.length + 1));
  return number !== undefined && value === `${prefix}/${number}` ? number : undefined;
}

/** Accept the configured API link or this platform's canonical configured web PR link. */
function nativeParentNumber(ctx: AdapterCtx, p: RepoRef, value: unknown): number | undefined {
  const web = `${ctx.webBaseUrl}/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/${ctx.http.provider === 'gitee' ? 'pulls' : 'merge_requests'}`;
  return numberFromLink(value, `${repoPrefix(ctx, p)}/pulls`) ?? numberFromLink(value, web);
}

/** The GitHub Issues API is authoritative for both issues and PRs. A 404 is not proof of either. */
async function verifyGitHub(
  ctx: AdapterCtx,
  p: CommentKey,
  row: Row,
  domain: 'issues' | 'pulls',
  response: HttpResponse,
  headers: HttpRequestSpec['headers'],
): Promise<void> {
  const prefix = repoPrefix(ctx, p);
  if (
    classify(row, 'github') === 'other' ||
    (row.url !== undefined && row.url !== `${prefix}/issues/comments/${p.commentId}`)
  )
    throw ctx.http.invalidResponse(response, 'Contradictory GitHub comment identity');
  const n = numberFromLink(row.issue_url, `${prefix}/issues`);
  if (n === undefined || (p.pullNumber !== undefined && n !== p.pullNumber))
    throw ctx.http.invalidResponse(
      response,
      'Missing or mismatched same-repository GitHub issue_url',
    );
  const parent = await ctx.http.request({
    method: 'GET',
    path: '/repos/{owner}/{repo}/issues/{number}',
    pathParams: { owner: p.owner, repo: p.repo, number: String(n) },
    headers,
  });
  requireCompleted(ctx.http, parent);
  const issue = objectRow(parent.json);
  if (
    !issue ||
    positiveId(issue.number) !== n ||
    issue.url !== row.issue_url ||
    positiveId(issue.id) === undefined ||
    typeof issue.title !== 'string' ||
    (issue.state !== 'open' && issue.state !== 'closed')
  )
    throw ctx.http.invalidResponse(parent, 'Invalid GitHub parent issue identity');
  const isPull = 'pull_request' in issue;
  if (
    (isPull && numberFromLink(objectRow(issue.pull_request)?.url, `${prefix}/pulls`) !== n) ||
    isPull !== (domain === 'pulls')
  )
    throw ctx.http.invalidResponse(
      parent,
      'Comment does not have the requested GitHub parent type',
    );
}

/** Native line/file markers override a contradictory ordinary-comment discriminator. */
function classify(row: Row, provider: string): 'ordinary' | 'other' | 'unknown' {
  const lineKeys = [
    'position',
    'original_position',
    'path',
    'new_line',
    'old_line',
    'line',
    'original_line',
    'diff_hunk',
    'diff_position',
    'diff_position_id',
    'diff_file',
    'commit_id',
    'original_commit_id',
    'side',
    'start_line',
    'position_type',
    'new_path',
    'old_path',
    'start_new_line',
    'start_old_line',
    'pull_request_review_id',
    'in_reply_to_id',
  ];
  if (
    lineKeys.some((k) => present(row[k]) && row[k] !== '') ||
    row.resolved === true ||
    (provider === 'gitee' && row.resolved === false)
  )
    return 'other';
  if (row.comment_type === 'pr_comment') return 'ordinary';
  return !present(row.comment_type) ? 'unknown' : 'other';
}

/** Preserve every raw row until pagination is complete. Filtering early can hide a later page. */
async function nativeCommentPages(
  ctx: AdapterCtx,
  p: ListCommentsParams,
  filter: 'pr_comment' | 'diff_comment',
  strict: boolean,
) {
  return collectPages(
    ctx.http,
    {
      method: 'GET',
      path: '/repos/{owner}/{repo}/pulls/{number}/comments',
      pathParams: { owner: p.owner, repo: p.repo, number: String(p.number) },
      query: { comment_type: filter },
    },
    {
      maxPages: p.maxPages,
      requireComplete: strict,
      selectItems: (raw, { response }) => {
        requireCompleted(ctx.http, response);
        if (!Array.isArray(raw))
          throw ctx.http.invalidResponse(response, 'Expected a filtered PR comment list');
        return raw.map((value: unknown) => {
          const row = objectRow(value);
          const id = positiveId(row?.id);
          if (!row || id === undefined)
            throw ctx.http.invalidResponse(response, 'Invalid PR comment list identity');
          if (
            present(row.pull_request_url) &&
            nativeParentNumber(ctx, p, row.pull_request_url) !== positiveId(p.number)
          )
            throw ctx.http.invalidResponse(response, 'PR comment list returned a different parent');
          return { id, kind: classify(row, ctx.http.provider), row, response };
        });
      },
      keyOf: (entry) => `${entry.id}:${entry.kind}`,
    },
  );
}

/** Typed native rows are authoritative. A sparse row needs positive membership in the ordinary
 * view AND exclusion from the complete complementary review view; a server ignoring the filter
 * cannot prove that partition. Conflicting rows for one ID never authorize a mutation. */
export async function pullConversationRows(
  ctx: AdapterCtx,
  p: ListCommentsParams,
  strict = false,
): Promise<Row[]> {
  const params = strict ? { ...p, maxPages: MAX_PAGES_LIMIT } : p;
  const rows = await nativeCommentPages(ctx, params, 'pr_comment', strict);
  const excluded = new Set(rows.filter((e) => e.kind === 'other').map((e) => e.id));
  const sparse = rows.find((e) => e.kind === 'unknown');
  if (sparse) {
    if (excluded.size)
      throw ctx.http.invalidResponse(
        sparse.response,
        'Mixed untyped comments in the ordinary filter response',
      );
    const reviews = await nativeCommentPages(ctx, params, 'diff_comment', true);
    const reviewIds = new Set(reviews.map((e) => e.id));
    if (reviews.some((e) => e.kind === 'ordinary') || rows.some((e) => reviewIds.has(e.id)))
      throw ctx.http.invalidResponse(
        sparse.response,
        'The native filters do not establish separate comment types',
      );
  }
  const ordinary = new Map<number, Row>();
  for (const e of rows) if (!excluded.has(e.id)) ordinary.set(e.id, e.row);
  return [...ordinary.values()];
}

/** A sparse detail can be corroborated by membership in the parent's typed conversation list. */
export async function verifyCommentIdentity(
  ctx: AdapterCtx,
  p: CommentKey,
  domain: 'issues' | 'pulls',
  row: Row,
  response: HttpResponse,
  headers: HttpRequestSpec['headers'],
): Promise<void> {
  if (ctx.http.provider === 'github') return verifyGitHub(ctx, p, row, domain, response, headers);
  if (domain === 'issues') return;
  const kind = classify(row, ctx.http.provider);
  if (kind === 'other')
    throw ctx.http.invalidResponse(
      response,
      'Expected an ordinary PR conversation comment, not a review or line comment',
    );
  let parent = p.pullNumber;
  if (present(row.pull_request_url)) {
    const linked = nativeParentNumber(ctx, p, row.pull_request_url);
    if (linked === undefined || (parent !== undefined && linked !== parent))
      throw ctx.http.invalidResponse(response, 'Invalid or conflicting pull_request_url');
    parent = linked;
  }
  if (kind === 'ordinary' && (p.pullNumber === undefined || present(row.pull_request_url))) return;
  if (parent !== undefined) {
    const members = await pullConversationRows(ctx, { ...p, number: parent }, true);
    if (members.some((member) => positiveId(member.id) === p.commentId)) return;
  }
  throw ctx.http.invalidResponse(
    response,
    'Ordinary PR comment identity is unproven; a known pullNumber may be needed',
  );
}
