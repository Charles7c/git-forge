import type { HttpRequestSpec, HttpResponse } from '../core/http.js';
import { collectPages, MAX_PAGES_LIMIT } from '../core/paginate.js';
import type { GetPullRequestCommentParams, ListCommentsParams } from '../core/types.js';
import { commentParent, githubParentMatches } from './comment-links.js';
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

/** The GitHub Issues API is authoritative for both issues and PRs. A 404 is not proof of either. */
async function verifyGitHub(
  ctx: AdapterCtx,
  p: CommentKey,
  row: Row,
  domain: 'issues' | 'pulls',
  response: HttpResponse,
  headers: HttpRequestSpec['headers'],
): Promise<void> {
  if (classify(row, 'github') === 'other')
    throw ctx.http.invalidResponse(response, 'Contradictory GitHub review metadata');
  const n = commentParent(ctx, p, domain, row, response);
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
    !githubParentMatches(ctx, p, issue, n, domain) ||
    positiveId(issue.id) === undefined ||
    typeof issue.title !== 'string' ||
    (issue.state !== 'open' && issue.state !== 'closed')
  )
    throw ctx.http.invalidResponse(parent, 'Invalid GitHub parent issue identity');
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

/** A diff reply can appear as a root in the ordinary view. Inspect all descendants before
 * pagination deduplication; rejecting malformed trees is safer than losing exclusion evidence. */
function collectReviewIds(
  ctx: AdapterCtx,
  p: ListCommentsParams,
  row: Row,
  review: boolean,
  response: HttpResponse,
  excluded: Set<number>,
): void {
  const stack = [{ node: row, review }];
  while (stack.length) {
    const current = stack.pop()!;
    const id = positiveId(current.node.id);
    if (id === undefined)
      throw ctx.http.invalidResponse(response, 'Invalid nested comment identity');
    if (current.review) excluded.add(id);
    const parent = commentParent(ctx, { ...p, commentId: id }, 'pulls', current.node, response);
    if (parent !== undefined && parent !== positiveId(p.number))
      throw ctx.http.invalidResponse(response, 'PR comment list returned a different parent');
    const replies = current.node.reply;
    if (replies === undefined) continue;
    if (!Array.isArray(replies)) throw ctx.http.invalidResponse(response, 'Invalid PR reply list');
    for (const reply of replies) {
      const node = objectRow(reply);
      if (!node) throw ctx.http.invalidResponse(response, 'Invalid PR reply');
      stack.push({ node, review: current.review || classify(node, ctx.http.provider) === 'other' });
    }
  }
}

/** Preserve every raw row until pagination is complete. Filtering early can hide a later page. */
async function nativeCommentPages(
  ctx: AdapterCtx,
  p: ListCommentsParams,
  filter: 'pr_comment' | 'diff_comment',
  strict: boolean,
) {
  const excluded = new Set<number>();
  const rows = await collectPages(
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
          collectReviewIds(
            ctx,
            p,
            row,
            filter === 'diff_comment' || classify(row, ctx.http.provider) === 'other',
            response,
            excluded,
          );
          return { id, kind: classify(row, ctx.http.provider), row, response };
        });
      },
      keyOf: (entry) => `${entry.id}:${entry.kind}`,
    },
  );
  return { rows, excluded };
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
  const { rows, excluded } = await nativeCommentPages(ctx, params, 'pr_comment', strict);
  const sparse = rows.find((e) => e.kind === 'unknown');
  if (sparse) {
    if (excluded.size)
      throw ctx.http.invalidResponse(
        sparse.response,
        'Mixed untyped comments in the ordinary filter response',
      );
    const { rows: reviews, excluded: reviewIds } = await nativeCommentPages(
      ctx,
      params,
      'diff_comment',
      true,
    );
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
  const linked = commentParent(ctx, p, domain, row, response);
  if (linked !== undefined && p.pullNumber !== undefined && linked !== p.pullNumber)
    throw ctx.http.invalidResponse(response, 'Conflicting PR parent evidence');
  const parent = linked ?? p.pullNumber;
  if (kind === 'ordinary' && (p.pullNumber === undefined || linked !== undefined)) return;
  if (parent !== undefined) {
    const members = await pullConversationRows(ctx, { ...p, number: parent }, true);
    if (members.some((member) => positiveId(member.id) === p.commentId)) return;
  }
  throw ctx.http.invalidResponse(
    response,
    'Ordinary PR comment identity is unproven; a known pullNumber may be needed',
  );
}
