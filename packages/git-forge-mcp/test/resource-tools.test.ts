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
    const h = await connect(fullConfig(), [
      { match: '/labels/bug', method: 'GET', responses: [{ body: label }] },
      { match: '/labels?', method: 'GET', responses: [{ body: [label] }] },
      { match: '/labels/bug', method: 'PATCH', responses: [{ body: label }] },
      { match: '/labels/bug', method: 'DELETE', responses: [{ status: 204 }] },
      { match: '/pulls/12', responses: [{ body: pull }] },
      { match: '/issues/comments/8', responses: [{ body: comment }] },
      { match: '/pulls/comments/8', responses: [{ body: comment }] },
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
        const at = h.mock.calls.length;
        expect(await call(`git_get_${kind}_comment`, { commentId: 8 })).toMatchObject(comment);
        expect(
          await call(`git_update_${kind}_comment`, { commentId: 8, body: 'text' }),
        ).toMatchObject(comment);
        expect(await call(`git_delete_${kind}_comment`, { commentId: 8 })).toEqual({
          deleted: true,
        });
        const sent = h.mock.calls.slice(at);
        expect(sent.map((c) => c.method)).toEqual(['GET', 'PATCH', 'DELETE']);
        for (const c of sent)
          expect(
            new URL(c.url).pathname.endsWith(
              `/repos/o/r/${kind === 'issue' || provider === 'github' ? 'issues' : 'pulls'}/comments/8`,
            ),
          ).toBe(true);
      }
    } finally {
      await h.close();
    }
  });
});
