import { describe, expect, it } from 'vitest';
import { buildClient, EXPECTED_BASE_URLS } from '../helpers/clientHarness.js';
import { createMockFetch, jsonResponse, type MockRoute } from '../helpers/mockFetch.js';

const targets = [
  { repo: 'alpha', commentId: 11, pullNumber: 51, body: 'first' },
  { repo: 'beta', commentId: 22, pullNumber: 62, body: 'second' },
] as const;

/** Hold the first response until both public calls have reached the transport. */
function overlapping(routes: MockRoute[]) {
  const mock = createMockFetch(routes);
  let open!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    open = resolve;
  });
  const { client } = buildClient({
    fetch: async (input, init) => {
      const response = mock.fetch(input, init);
      if (mock.calls.length === 2) open();
      await bothStarted;
      return response;
    },
  });
  return { client, mock };
}

describe.each(['gitee', 'github', 'atomgit'] as const)(
  '%s concurrent comment writes',
  (provider) => {
    it.each([
      'updateIssueComment',
      'deleteIssueComment',
      'updatePullRequestComment',
      'deletePullRequestComment',
    ] as const)(
      '%s keeps each proof, write and readback on its original target',
      async (method) => {
        const pr = method.includes('PullRequest');
        const update = method.startsWith('update');
        const preflight = pr || provider === 'github';
        const routes: MockRoute[] = [];
        const traces = targets.map(({ repo, commentId, pullNumber, body }) => {
          const root = `${EXPECTED_BASE_URLS[provider]}/repos/qa/${repo}`;
          const detail = `${root}/${pr && provider !== 'github' ? 'pulls' : 'issues'}/comments/${commentId}`;
          const parent = `${root}/issues/${pullNumber}`;
          const evidence =
            provider === 'github'
              ? { issue_url: parent }
              : pr
                ? {
                    pull_request_url: `${root}/pulls/${pullNumber}`,
                    comment_type: 'pr_comment',
                  }
                : {};
          const row = { ...evidence, id: commentId, created_at: '2026-01-01T00:00:00Z' };
          routes.push(
            {
              method: 'GET',
              match: detail,
              responses: [
                ...(preflight ? [jsonResponse({ ...row, body: 'old' })] : []),
                jsonResponse({ ...row, body }),
              ],
            },
            {
              method: 'GET',
              match: parent,
              responses: [
                jsonResponse({
                  id: pullNumber,
                  number: pullNumber,
                  url: parent,
                  title: 'parent',
                  state: 'open',
                  ...(pr && { pull_request: { url: `${root}/pulls/${pullNumber}` } }),
                }),
              ],
            },
            { method: update ? 'PATCH' : 'DELETE', match: detail, responses: [{ status: 204 }] },
          );
          const proof = [
            ['GET', detail, undefined],
            ...(provider === 'github' ? [['GET', parent, undefined]] : []),
          ];
          return [
            ...(preflight ? proof : []),
            [update ? 'PATCH' : 'DELETE', detail, update ? { body } : undefined],
            ...(update ? proof : []),
          ];
        });
        const { client, mock } = overlapping(routes);
        const params = { provider, owner: 'qa', ...targets[0] };
        const first = client[method](params);
        Object.assign(params, targets[1]);
        const second = client[method](params);
        const results = await Promise.allSettled([first, second]);
        expect(mock.calls).toHaveLength(traces.flat().length);
        for (const [i, { repo }] of targets.entries()) {
          const calls = mock.calls.filter((c) => c.url.includes(`/${repo}/`));
          expect(calls.map((c) => [c.method, c.url, c.form ?? c.json])).toEqual(traces[i]);
        }
        expect(results).toMatchObject(
          targets.map(({ repo, commentId: id, body }) => ({
            status: 'fulfilled',
            value: update ? { provider, repo, id, body } : undefined,
          })),
        );
      },
    );
  },
);

it('ensureLabel creates only in the provider and repo whose catalog it checked', async () => {
  const path = 'https://api.github.com/repos/qa/alpha/labels';
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: path, responses: [jsonResponse([])] },
    { method: 'POST', match: path, responses: [jsonResponse({ name: 'bug', color: '112233' })] },
  ]);
  const params = {
    provider: 'github' as const,
    owner: 'qa',
    repo: 'alpha',
    name: 'bug',
    color: '112233',
  };
  const pending = client.ensureLabel(params);
  Object.assign(params, { provider: 'gitee', repo: 'beta', name: 'other', color: 'ffffff' });
  await expect(pending).resolves.toMatchObject({ repo: 'alpha', name: 'bug' });
  expect(mock.calls.map((c) => [c.method, c.url.split('?')[0], c.json])).toEqual([
    ['GET', path, undefined],
    ['POST', path, { name: 'bug', color: '112233' }],
  ]);
});
