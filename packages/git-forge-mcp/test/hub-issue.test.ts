import { githubIssueRoute } from '../../git-forge/test/helpers/githubIssueRoute.js';
import { describe, expect, it } from 'vitest';
import {
  connect,
  fullConfig,
  isErrorResult,
  resultJson,
  resultText,
} from './helpers/mcpHarness.js';

describe('Hub existing MCP tools', () => {
  it.each(['gitee', 'github'] as const)(
    'forwards %s native state intent and target labels',
    async (provider) => {
      const state = provider === 'github' ? 'closed' : 'progressing';
      const patch = {
        state,
        ...(provider === 'github' ? { state_reason: 'not_planned' } : {}),
        labels: ['bug'],
      };
      const fact = {
        repository: { full_name: 'o/r' },
        number: 7,
        title: 'same',
        state,
        ...(provider === 'github' ? { state_reason: 'not_planned' } : {}),
        labels: [{ name: 'bug' }],
      };
      const h = await connect(fullConfig(), [
        githubIssueRoute(7, { owner: 'o', repo: 'r' }),
        { match: '/labels?', responses: [{ body: [{ id: 7, name: 'bug' }] }] },
        { method: 'PATCH', match: '/issues/7', responses: [{ body: fact }] },
      ]);
      try {
        const res = await h.client.callTool({
          name: 'git_update_issue',
          arguments: { provider, owner: 'o', repo: 'r', number: 7, ...patch },
        });
        expect(isErrorResult(res), resultText(res)).toBe(false);
        expect(resultJson(res)).toMatchObject({
          number: '7',
          labels: ['bug'],
          ...(provider === 'github'
            ? { state_reason: 'not_planned' }
            : { native_state: 'progressing' }),
        });
        expect(h.mock.calls.map((c) => c.method)).toEqual(
          provider === 'github' ? ['GET', 'GET', 'PATCH'] : ['GET', 'PATCH'],
        );
        expect(provider === 'github' ? h.mock.calls.at(-1)!.json : h.mock.calls[1]!.form).toEqual(
          provider === 'github'
            ? { state: 'closed', state_reason: 'not_planned', labels: [{ id: 7 }] }
            : { repo: 'r', state: 'progressing', labels: 'bug' },
        );
      } finally {
        await h.close();
      }
    },
  );
  it('forwards the exact GitHub planning status name and returns the confirmed status', async () => {
    const ref = { owner: 'o', repo: 'r', number: 7 };
    const status = { id: 12, name: '  Ready for review  ', category: 'in_progress' };
    const h = await connect(fullConfig(), [
      githubIssueRoute(ref.number, ref),
      {
        method: 'PATCH',
        match: '/issues/7',
        responses: [
          {
            body: {
              html_url: 'https://github.com/o/r/issues/7',
              number: 7,
              title: 'Review',
              state: 'open',
              labels: [],
              status,
            },
          },
        ],
      },
    ]);
    try {
      const res = await h.client.callTool({
        name: 'git_update_issue',
        arguments: { provider: 'github', ...ref, status: status.name },
      });
      expect(isErrorResult(res), resultText(res)).toBe(false);
      expect(resultJson(res)).toMatchObject({ state: 'open', status });
      expect(h.mock.calls.map((call) => call.method)).toEqual(['GET', 'PATCH']);
      expect(h.mock.calls[1]?.json).toEqual({ status: status.name });
    } finally {
      await h.close();
    }
  });

  it.each([
    [{ provider: 'gitee' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ provider: 'atomgit' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ provider: 'github', state: 'closed' }, 'INVALID_ARGUMENT'],
    [{ provider: 'github', state_reason: 'not_planned' }, 'INVALID_ARGUMENT'],
  ] as const)('rejects status with %j before any HTTP request', async (fields, code) => {
    const h = await connect();
    try {
      const res = await h.client.callTool({
        name: 'git_update_issue',
        arguments: { ...fields, owner: 'o', repo: 'r', number: 7, status: 'Ready' },
      });
      expect(isErrorResult(res)).toBe(true);
      expect(h.mock.calls).toHaveLength(0);
      expect(resultText(res)).toContain(`[${code}]`);
    } finally {
      await h.close();
    }
  });

  it.each(['', ' \t ', { name: 'Ready' }])(
    'rejects invalid status %j at the tool boundary',
    async (status) => {
      const h = await connect();
      try {
        const res = await h.client.callTool({
          name: 'git_update_issue',
          arguments: { provider: 'github', owner: 'o', repo: 'r', number: 7, status },
        });
        expect(isErrorResult(res)).toBe(true);
        expect(resultText(res)).toContain('status');
        expect(h.mock.calls).toHaveLength(0);
      } finally {
        await h.close();
      }
    },
  );

  it('rejects unsupported native intent and read-only fields without transport', async () => {
    const h = await connect();
    try {
      for (const invalid of [
        { provider: 'atomgit', state: 'closed', state_reason: 'completed' },
        { provider: 'gitee', state: 'open', issue_state: 'progressing' },
      ]) {
        const res = await h.client.callTool({
          name: 'git_update_issue',
          arguments: { ...invalid, owner: 'o', repo: 'r', number: 7 },
        });
        expect(isErrorResult(res)).toBe(true);
      }
      expect(h.mock.calls).toHaveLength(0);
    } finally {
      await h.close();
    }
  });
  it('can request a complete catalog before choosing labels', async () => {
    const h = await connect(fullConfig(), [
      { match: '/labels?', responses: [{ body: [{ name: 'bug' }], headers: { total_page: '2' } }] },
    ]);
    try {
      const res = await h.client.callTool({
        name: 'git_list_labels',
        arguments: { provider: 'gitee', owner: 'o', repo: 'r', requireComplete: true, maxPages: 1 },
      });
      expect(isErrorResult(res)).toBe(true);
      expect(resultText(res)).toContain('PAGINATION_LIMIT');
    } finally {
      await h.close();
    }
  });
});
