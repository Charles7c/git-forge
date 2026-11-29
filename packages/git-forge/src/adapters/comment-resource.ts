import type { HttpRequestSpec, HttpResponse } from '../core/http.js';
import type { Comment, UpdateCommentParams } from '../core/types.js';
import { deleteResource } from './delete-resource.js';
import { positiveId, verifyCommentIdentity, type CommentKey } from './comment-identity.js';
import { objectRow, requireCompleted } from './write-confirmation.js';
import type { AdapterCtx, WithProvider } from './types.js';

type CommentMapper = (owner: string, repo: string, raw: unknown, parentUrl: undefined) => Comment;

/** Shared HTTP addresses do not imply shared ownership: prove the requested comment kind before mutation. */
export function commentResource(
  domain: 'issues' | 'pulls',
  map: CommentMapper,
  options: Pick<HttpRequestSpec, 'headers' | 'paramsIn'> & { emptyAcknowledgement?: boolean } = {},
) {
  const address = (
    ctx: AdapterCtx,
    p: CommentKey,
  ): Pick<HttpRequestSpec, 'path' | 'pathParams' | 'headers'> => ({
    path: `/repos/{owner}/{repo}/${ctx.http.provider === 'github' ? 'issues' : domain}/comments/{id}`,
    pathParams: { owner: p.owner, repo: p.repo, id: String(p.commentId) },
    headers: options.headers,
  });
  const read = async (
    ctx: AdapterCtx,
    p: CommentKey,
    response: HttpResponse,
    expectedBody?: string,
  ): Promise<Comment> => {
    requireCompleted(ctx.http, response);
    const row = objectRow(response.json);
    if (
      !row ||
      positiveId(row.id) !== p.commentId ||
      typeof row.body !== 'string' ||
      typeof row.created_at !== 'string' ||
      !row.created_at.trim()
    )
      throw ctx.http.invalidResponse(
        response,
        'Expected the requested comment with its body and creation time',
      );
    if (expectedBody !== undefined && row.body !== expectedBody)
      throw ctx.http.invalidResponse(
        response,
        'Comment response does not confirm the submitted body',
      );
    await verifyCommentIdentity(ctx, p, domain, row, response, options.headers);
    return map(p.owner, p.repo, row, undefined);
  };
  const get = async (
    ctx: AdapterCtx,
    p: WithProvider<CommentKey>,
    expectedBody?: string,
  ): Promise<Comment> =>
    read(ctx, p, await ctx.http.request({ ...address(ctx, p), method: 'GET' }), expectedBody);
  const preflight = async (ctx: AdapterCtx, p: WithProvider<CommentKey>): Promise<void> => {
    if (domain === 'pulls' || ctx.http.provider === 'github') await get(ctx, p);
  };
  return {
    get,
    async update(
      this: void,
      ctx: AdapterCtx,
      p: WithProvider<CommentKey & UpdateCommentParams>,
    ): Promise<Comment> {
      await preflight(ctx, p);
      const response = await ctx.http.request({
        ...address(ctx, p),
        method: 'PATCH',
        body: { body: p.body },
        paramsIn: options.paramsIn,
        allowEmptyOk: options.emptyAcknowledgement,
      });
      requireCompleted(ctx.http, response);
      const row = objectRow(response.json);
      const acknowledged =
        response.status === 204 ||
        (options.emptyAcknowledgement &&
          (response.json === undefined || (row && Object.keys(row).length === 0)));
      return acknowledged ? get(ctx, p, p.body) : read(ctx, p, response, p.body);
    },
    async delete(this: void, ctx: AdapterCtx, p: WithProvider<CommentKey>): Promise<void> {
      await preflight(ctx, p);
      await deleteResource(ctx.http, address(ctx, p));
    },
  };
}
