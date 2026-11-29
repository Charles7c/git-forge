import type { HttpRequestSpec, HttpResponse } from '../core/http.js';
import { collectEvidencePages, MAX_PAGES_LIMIT } from '../core/paginate.js';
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

interface CommentEntry {
  id: number;
  kind: ReturnType<typeof classify>;
  row: Row;
  response: HttpResponse;
}

type ReplyParents = Map<number, { id: number; response: HttpResponse }>;

/** A review reply can reappear as a flat root with additional children on another page.
 * Resolve the complete parent chains before admitting any AtomGit descendants. */
function excludeReviewBranches(
  ctx: AdapterCtx,
  parents: ReplyParents,
  excluded: Set<number>,
): void {
  const checked = new Set<number>();
  for (const [child, edge] of parents) {
    const chain = new Set<number>();
    let id: number | undefined = child;
    while (id !== undefined && !checked.has(id) && !excluded.has(id)) {
      if (chain.has(id)) throw ctx.http.invalidResponse(edge.response, 'Cyclic PR reply identity');
      chain.add(id);
      id = parents.get(id)?.id;
    }
    for (const member of chain) {
      if (id !== undefined && excluded.has(id)) excluded.add(member);
      checked.add(member);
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
  const atomgit = ctx.http.provider === 'atomgit';
  const entries = new Map<string, CommentEntry>();
  const excluded = new Set<number>();
  const parents: ReplyParents = new Map();
  let needsProof = false;

  function inspect(root: unknown, response: HttpResponse): void {
    const stack: { raw: unknown; parent?: number; review: boolean }[] = [
      { raw: root, review: filter === 'diff_comment' },
    ];
    while (stack.length) {
      const current = stack.pop()!;
      const row = objectRow(current.raw);
      const id = positiveId(row?.id);
      if (!row || id === undefined)
        throw ctx.http.invalidResponse(response, 'Invalid PR comment identity');
      const pull = commentParent(ctx, { ...p, commentId: id }, 'pulls', row, response);
      if (pull !== undefined && pull !== positiveId(p.number))
        throw ctx.http.invalidResponse(response, 'PR comment list returned a different parent');
      const kind = classify(row, ctx.http.provider);
      const review = current.review || kind === 'other';
      if (review) excluded.add(id);
      if (atomgit && current.parent !== undefined) {
        const prior = parents.get(id);
        if (prior && prior.id !== current.parent)
          throw ctx.http.invalidResponse(response, 'Conflicting PR reply parents');
        parents.set(id, { id: current.parent, response });
        needsProof = true;
      }
      if (current.parent === undefined || (atomgit && !review)) {
        const key = `${id}:${kind}`;
        if (!entries.has(key)) entries.set(key, { id, kind, row, response });
        if (kind === 'unknown') needsProof = true;
      }
      if (row.reply === undefined) continue;
      if (!Array.isArray(row.reply))
        throw ctx.http.invalidResponse(response, 'Invalid PR reply list');
      for (let i = row.reply.length - 1; i >= 0; i--)
        stack.push({ raw: row.reply[i], parent: id, review });
    }
  }

  await collectEvidencePages(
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
        // Page size counts roots on the wire, not the number of replies we emit.
        for (const root of raw) inspect(root, response);
        return raw as Row[];
      },
      keyOf: (row) => String(row.id),
    },
    !strict && atomgit ? () => needsProof : undefined,
  );
  excludeReviewBranches(ctx, parents, excluded);
  return { rows: [...entries.values()], excluded };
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
