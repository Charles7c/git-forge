import type { HttpRequestSpec, HttpResponse } from '../core/http.js';
import type { Comment, GetCommentParams, UpdateCommentParams } from '../core/types.js';
import { deleteResource } from './delete-resource.js';
import type { AdapterCtx, WithProvider } from './types.js';

type CommentMapper = (owner: string, repo: string, raw: unknown, parentUrl: undefined) => Comment;

/** A comment ID addresses a repository resource; no parent issue/PR number or URL is implied. */
export function commentResource(
  domain: 'issues' | 'pulls',
  map: CommentMapper,
  options: Pick<HttpRequestSpec, 'headers' | 'paramsIn'> & { emptyAcknowledgement?: boolean } = {},
) {
  const address = (
    p: GetCommentParams,
  ): Pick<HttpRequestSpec, 'path' | 'pathParams' | 'headers'> => ({
    path: `/repos/{owner}/{repo}/${domain}/comments/{id}`,
    pathParams: { owner: p.owner, repo: p.repo, id: String(p.commentId) },
    headers: options.headers,
  });
  const read = (ctx: AdapterCtx, p: GetCommentParams, response: HttpResponse): Comment => {
    const row = response.json as
      { id?: unknown; body?: unknown; created_at?: unknown } | null | undefined;
    const id = typeof row?.id === 'string' && /^\d+$/.test(row.id) ? Number(row.id) : row?.id;
    if (
      id !== p.commentId ||
      typeof row?.body !== 'string' ||
      typeof row.created_at !== 'string' ||
      !row.created_at.trim()
    ) {
      throw ctx.http.invalidResponse(
        response,
        'Expected the requested comment with its body and creation time',
      );
    }
    return map(p.owner, p.repo, row, undefined);
  };
  const get = async (ctx: AdapterCtx, p: WithProvider<GetCommentParams>): Promise<Comment> =>
    read(ctx, p, await ctx.http.request({ ...address(p), method: 'GET' }));

  return {
    get,
    async update(
      this: void,
      ctx: AdapterCtx,
      p: WithProvider<UpdateCommentParams>,
    ): Promise<Comment> {
      const response = await ctx.http.request({
        ...address(p),
        method: 'PATCH',
        body: { body: p.body },
        paramsIn: options.paramsIn,
        allowEmptyOk: options.emptyAcknowledgement,
      });
      const raw = response.json;
      if (
        response.status === 204 ||
        (options.emptyAcknowledgement &&
          (raw === undefined ||
            (raw !== null &&
              typeof raw === 'object' &&
              !Array.isArray(raw) &&
              Object.keys(raw).length === 0)))
      ) {
        return get(ctx, p);
      }
      return read(ctx, p, response);
    },
    async delete(this: void, ctx: AdapterCtx, p: WithProvider<GetCommentParams>): Promise<void> {
      await deleteResource(ctx.http, address(p));
    },
  };
}
