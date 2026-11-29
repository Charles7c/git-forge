import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const comment = { id: 23, body: 'edited & saved', created_at: '2026-01-01T00:00:00Z' };
describe.each(['github', 'gitee', 'atomgit'] as const)('%s individual comments', (provider) => {
  describe.each(['Issue', 'PullRequest'] as const)('%s', (kind) => {
    const ref = { provider, ...REPO, commentId: 23 };
    const path = `/repos/${REPO.owner}/${REPO.repo}/${provider === 'github' || kind === 'Issue' ? 'issues' : 'pulls'}/comments/23`;
    it('addresses the conversation comment by its own id for all three operations', async () => {
      const { client, mock } = buildClient({}, [
        { match: path, method: 'GET', responses: [jsonResponse(comment)] },
        {
          match: path,
          method: 'PATCH',
          responses: [provider === 'atomgit' ? { status: 200 } : jsonResponse(comment)],
        },
        {
          match: path,
          method: 'DELETE',
          responses: [provider === 'atomgit' ? jsonResponse({}) : { status: 204 }],
        },
      ]);
      expect(await client[`get${kind}Comment`](ref)).toMatchObject({ ...comment, provider });
      expect(await client[`update${kind}Comment`]({ ...ref, body: comment.body })).toMatchObject({
        ...comment,
        provider,
      });
      await expect(client[`delete${kind}Comment`](ref)).resolves.toBeUndefined();
      expect(mock.calls.map((c) => c.method)).toEqual(
        provider === 'atomgit' ? ['GET', 'PATCH', 'GET', 'DELETE'] : ['GET', 'PATCH', 'DELETE'],
      );
      expect(provider === 'gitee' ? mock.calls[1]!.form : mock.calls[1]!.json).toEqual({
        body: comment.body,
      });
      for (const c of mock.calls) expect(new URL(c.url).pathname.endsWith(path)).toBe(true);
    });
    it('rejects invalid ids and a blank edit before transport', async () => {
      const { client, mock } = buildClient();
      for (const commentId of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        await expect(client[`delete${kind}Comment`]({ ...ref, commentId })).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
        });
      }
      await expect(client[`update${kind}Comment`]({ ...ref, body: '  ' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      expect(mock.calls).toHaveLength(0);
    });
    it('does not report a different comment as the requested one', async () => {
      const { client } = buildClient({}, [
        { match: path, responses: [jsonResponse({ ...comment, id: 24 })] },
      ]);
      await expect(client[`get${kind}Comment`](ref)).rejects.toMatchObject({
        code: 'PROVIDER_ERROR',
        provider,
      });
    });
    it('preserves upstream status and request id without a follow-up request', async () => {
      const { client, mock } = buildClient({}, [
        {
          match: path,
          responses: [
            jsonResponse(
              { message: 'gone' },
              { status: 404, headers: { 'x-request-id': 'fixture-23' } },
            ),
          ],
        },
      ]);
      await expect(client[`update${kind}Comment`]({ ...ref, body: 'new' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
        provider,
        status: 404,
        requestId: 'fixture-23',
      });
      expect(mock.calls).toHaveLength(1);
    });
  });
});
