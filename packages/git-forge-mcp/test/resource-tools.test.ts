import { describe, expect, it } from 'vitest';
import {
  connect,
  fullConfig,
  isErrorResult,
  resultJson,
  resultText,
} from './helpers/mcpHarness.js';

/** Exercise all ten new tool names over the actual MCP protocol, not a stub of the SDK facade. */
describe.each(['github', 'gitee', 'atomgit'] as const)('%s resource tools', (provider) => {
  it('dispatches labels, pull edits, and both comment domains and returns JSON-safe results', async () => {
    const label = { name: 'bug', color: 'ff0000' };
    const pull = {
      number: 12,
      title: 'updated',
      state: 'open',
      head: { ref: 'feature', sha: 'abc' },
      base: { ref: 'main', sha: 'def' },
    };
    const comment = { id: 8, body: 'text', created_at: '2026-01-01T00:00:00Z' };
    const api = 'https://api.github.com/repos/o/r';
    const h = await connect(fullConfig(), [
      { match: '/labels/bug', method: 'GET', responses: [{ body: label }] },
      { match: '/labels?', method: 'GET', responses: [{ body: [label] }] },
      { match: '/labels/bug', method: 'PATCH', responses: [{ body: label }] },
      { match: '/labels/bug', method: 'DELETE', responses: [{ status: 204 }] },
      { match: '/pulls/12', responses: [{ body: pull }] },
      { match: '/comments/', method: 'DELETE', responses: [{ status: 204 }] },
      {
        match: '/issues/comments/8',
        responses: [{ body: { ...comment, issue_url: `${api}/issues/1` } }],
      },
      {
        match: '/issues/1',
        responses: [
          { body: { id: 601, number: 1, title: 'issue', state: 'open', url: `${api}/issues/1` } },
        ],
      },
      {
        match: '/issues/comments/9',
        responses: [{ body: { ...comment, id: 9, issue_url: `${api}/issues/2` } }],
      },
      {
        match: '/issues/2',
        responses: [
          {
            body: {
              id: 602,
              number: 2,
              title: 'pull',
              state: 'open',
              url: `${api}/issues/2`,
              pull_request: { url: `${api}/pulls/2` },
            },
          },
        ],
      },
      {
        match: '/pulls/comments/9',
        responses: [{ body: { ...comment, id: 9, comment_type: 'pr_comment' } }],
      },
    ]);
    try {
      const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
        const result = await h.client.callTool({
          name,
          arguments: { provider, owner: 'o', repo: 'r', ...args },
        });
        expect(isErrorResult(result), resultText(result)).toBe(false);
        return resultJson(result);
      };
      expect(await call('git_get_label', { name: 'bug' })).toMatchObject({
        provider,
        name: 'bug',
        color: '#ff0000',
      });
      expect(await call('git_update_label', { name: 'bug', color: 'f00' })).toMatchObject({
        provider,
        name: 'bug',
      });
      expect(await call('git_delete_label', { name: 'bug' })).toEqual({ deleted: true });
      expect(await call('git_update_pull_request', { number: 12, title: 'updated' })).toMatchObject(
        { provider, number: 12, title: 'updated' },
      );
      for (const kind of ['issue', 'pull_request']) {
        const commentId = kind === 'issue' ? 8 : 9;
        const at = h.mock.calls.length;
        expect(await call(`git_get_${kind}_comment`, { commentId })).toMatchObject({
          ...comment,
          id: commentId,
        });
        expect(await call(`git_update_${kind}_comment`, { commentId, body: 'text' })).toMatchObject(
          { ...comment, id: commentId },
        );
        expect(await call(`git_delete_${kind}_comment`, { commentId })).toEqual({
          deleted: true,
        });
        const sent = h.mock.calls.slice(at);
        const scoped = provider === 'github' || kind === 'pull_request';
        const read = provider === 'github' ? ['GET', 'GET'] : ['GET'];
        expect(sent.map((c) => c.method)).toEqual([
          ...read,
          ...(scoped ? read : []),
          'PATCH',
          ...(provider === 'github' ? ['GET'] : []),
          ...(scoped ? read : []),
          'DELETE',
        ]);
        for (const c of sent) {
          const pathname = new URL(c.url).pathname;
          const parent = `/repos/o/r/issues/${kind === 'issue' ? 1 : 2}`;
          if (provider === 'github' && c.method === 'GET' && pathname === parent) continue;
          expect(
            pathname.endsWith(
              `/repos/o/r/${kind === 'issue' || provider === 'github' ? 'issues' : 'pulls'}/comments/${commentId}`,
            ),
          ).toBe(true);
        }
      }
    } finally {
      await h.close();
    }
  });
  it('refuses a review or wrong GitHub parent without sending DELETE over MCP', async () => {
    const api = 'https://api.github.com/repos/o/r';
    const comment = { id: 23, body: 'review', created_at: '2026-01-01T00:00:00Z' };
    const h = await connect(fullConfig(), [
      {
        match: '/issues/comments/23',
        responses: [{ body: { ...comment, issue_url: `${api}/issues/4` } }],
      },
      {
        match: '/issues/4',
        responses: [
          { body: { id: 104, number: 4, url: `${api}/issues/4`, title: 'issue', state: 'open' } },
        ],
      },
      {
        match: '/pulls/comments/23',
        responses: [
          { body: { ...comment, comment_type: 'diff_comment', position: { new_line: 3 } } },
        ],
      },
    ]);
    try {
      const result = await h.client.callTool({
        name: 'git_delete_pull_request_comment',
        arguments: { provider, owner: 'o', repo: 'r', commentId: 23 },
      });
      expect(isErrorResult(result)).toBe(true);
      expect(resultText(result)).toContain('[PROVIDER_ERROR]');
      expect(h.mock.calls.map((c) => c.method)).toEqual(
        provider === 'github' ? ['GET', 'GET'] : ['GET'],
      );
    } finally {
      await h.close();
    }
  });
});

it.each([false, true])(
  'passes the optional native parent hint over MCP without changing the write endpoint (nested=%s)',
  async (nested) => {
    const comment = { id: 42, body: 'hello', created_at: '2026-01-01T00:00:00Z' };
    const member = { ...comment, comment_type: 'pr_comment' };
    const h = await connect(fullConfig(), [
      { match: '/pulls/comments/42', method: 'GET', responses: [{ body: comment }] },
      {
        match: '/pulls/7/comments',
        responses: [{ body: nested ? [{ ...member, id: 41, reply: [member] }] : [member] }],
      },
      { match: '/pulls/comments/42', method: 'DELETE', responses: [{ body: {} }] },
    ]);
    try {
      const result = await h.client.callTool({
        name: 'git_delete_pull_request_comment',
        arguments: { provider: 'atomgit', owner: 'o', repo: 'r', commentId: 42, pullNumber: 7 },
      });
      expect(isErrorResult(result), resultText(result)).toBe(false);
      expect(resultJson(result)).toEqual({ deleted: true });
      expect(h.mock.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'DELETE']);
      expect(new URL(h.mock.calls[1]!.url).searchParams.get('comment_type')).toBe('pr_comment');
    } finally {
      await h.close();
    }
  },
);
