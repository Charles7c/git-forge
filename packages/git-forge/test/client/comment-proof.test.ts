import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const row = { id: 23, body: 'note', created_at: '2026-01-01T00:00:00Z' };
const key = { ...REPO, commentId: 23 };
const enterprise = 'https://enterprise.invalid/api/v3';
const repo = `/repos/${REPO.owner}/${REPO.repo}`;
const issueUrl = `${enterprise}${repo}/issues/11`;
const issue = { id: 111, number: 11, url: issueUrl, title: 'parent', state: 'open' };

describe('GitHub verified parent lookup', () => {
  it.each([
    undefined,
    `${issueUrl}?a=b`,
    `${issueUrl}#fragment`,
    `${issueUrl}/../11`,
    issueUrl.replace('enterprise.invalid', 'other.invalid'),
    issueUrl.replace('/api/v3', '/else'),
    issueUrl.replace('/demo-kit/', '/other/'),
    issueUrl.replace('/11', '/0'),
    issueUrl.replace('enterprise.invalid', 'other@enterprise.invalid'),
  ])('never follows a noncanonical parent link (%s)', async (issue_url) => {
    const { client, mock } = buildClient({ github: { token: 'fixture', baseUrl: enterprise } }, [
      { match: '/issues/comments/23', responses: [jsonResponse({ ...row, issue_url })] },
    ]);
    await expect(client.deleteIssueComment({ ...key, provider: 'github' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
    expect(mock.calls.map((c) => [c.method, c.url])).toEqual([
      ['GET', `${enterprise}${repo}/issues/comments/23`],
    ]);
  });
  it.each([
    {},
    { ...issue, url: issueUrl.replace('/11', '/12') },
    { ...issue, number: 12 },
    { ...issue, pull_request: null },
    { ...issue, pull_request: {} },
    { ...issue, error: 'bad' },
    { ...issue, state: null },
    { ...issue, state: ['open'] },
  ])('a malformed parent is not proof of an ordinary issue', async (parent) => {
    const { client, mock } = buildClient({ github: { token: 'fixture', baseUrl: enterprise } }, [
      { match: '/issues/comments/23', responses: [jsonResponse({ ...row, issue_url: issueUrl })] },
      { match: issueUrl, responses: [jsonResponse(parent)] },
    ]);
    await expect(
      client.updateIssueComment({ ...key, provider: 'github', body: 'changed' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
  });
  it('propagates a parent 404; it is not evidence of a non-PR', async () => {
    const { client, mock } = buildClient({ github: { token: 'fixture', baseUrl: enterprise } }, [
      { match: '/issues/comments/23', responses: [jsonResponse({ ...row, issue_url: issueUrl })] },
      {
        match: issueUrl,
        responses: [
          jsonResponse(
            { message: 'gone' },
            { status: 404, headers: { 'x-request-id': 'parent-404' } },
          ),
        ],
      },
    ]);
    await expect(client.deleteIssueComment({ ...key, provider: 'github' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      requestId: 'parent-404',
    });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
  });
});

describe.each(['Issue', 'PullRequest'] as const)('GHES %s comment web evidence', (kind) => {
  const mount = 'https://ghe.example.invalid/forge';
  const api = `${mount}/api/v3`;
  const parent = `${api}${repo}/issues/11`;
  const detail = `${api}${repo}/issues/comments/23`;
  const path = `/${REPO.owner}/${REPO.repo}/${kind === 'Issue' ? 'issues' : 'pull'}/11`;
  const params = { ...key, provider: 'github' as const };
  function setup(commentWeb?: string, parentWeb?: string, webBaseUrl?: string) {
    return buildClient({ github: { token: 'fixture', baseUrl: api, webBaseUrl } }, [
      {
        method: 'GET',
        match: detail,
        responses: [jsonResponse({ ...row, issue_url: parent, html_url: commentWeb })],
      },
      {
        method: 'GET',
        match: parent,
        responses: [
          jsonResponse({
            ...issue,
            url: parent,
            html_url: parentWeb,
            ...(kind === 'PullRequest' && {
              pull_request: {
                url: `${api}${repo}/pulls/11`,
                html_url: parentWeb,
                ...(parentWeb && {
                  diff_url: `${parentWeb}.diff`,
                  patch_url: `${parentWeb}.patch`,
                }),
              },
            }),
          }),
        ],
      },
    ]);
  }
  it.each(['comment', 'parent', 'both', 'explicit'] as const)(
    'accepts matching %s URLs without following them',
    async (source) => {
      const explicit = source === 'explicit' ? 'https://ui.example.invalid/tenant' : undefined;
      const web = (explicit ?? mount) + path;
      const { client, mock } = setup(
        source === 'parent' ? undefined : `${web}#issuecomment-23`,
        source === 'comment' ? undefined : web,
        explicit,
      );
      await expect(client[`get${kind}Comment`](params)).resolves.toMatchObject({
        id: 23,
        body: 'note',
      });
      expect(mock.calls.map((c) => [c.method, c.url])).toEqual([
        ['GET', detail],
        ['GET', parent],
      ]);
    },
  );
  it.each([
    ['public comment', `https://github.com${path}#issuecomment-23`, undefined, undefined],
    ['public parent', undefined, `https://github.com${path}`, undefined],
    ['wrong mount', undefined, `https://ghe.example.invalid${path}`, undefined],
    ['wrong port', undefined, `https://ghe.example.invalid:8443/forge${path}`, undefined],
    ['wrong comment', `${mount}${path}#issuecomment-24`, undefined, undefined],
    ['explicit root wins', undefined, mount + path, 'https://ui.example.invalid'],
  ] as const)('rejects %s before mutation', async (_label, commentWeb, parentWeb, explicit) => {
    const { client, mock } = setup(commentWeb, parentWeb, explicit);
    await expect(client[`delete${kind}Comment`](params)).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
    expect(mock.calls.map((c) => [c.method, c.url])).toEqual(
      commentWeb
        ? [['GET', detail]]
        : [
            ['GET', detail],
            ['GET', parent],
          ],
    );
  });
});

describe.each(['gitee', 'atomgit'] as const)('%s sparse comment detail', (provider) => {
  const api = provider === 'gitee' ? 'https://gitee.com/api/v5' : 'https://api.atomgit.com/api/v5';
  const path = '/pulls/11/comments';
  it.each(['link', 'hint'] as const)(
    'authorizes a sparse detail only after same-parent filtered membership via %s',
    async (source) => {
      const detail =
        source === 'link' ? { ...row, pull_request_url: `${api}${repo}/pulls/11` } : row;
      const { client, mock } = buildClient({}, [
        { match: '/pulls/comments/23', method: 'GET', responses: [jsonResponse(detail)] },
        {
          match: path,
          responses: [
            jsonResponse([], { headers: { total_page: '2' } }),
            jsonResponse([{ ...row, comment_type: 'pr_comment' }]),
          ],
        },
        { match: '/pulls/comments/23', method: 'DELETE', responses: [{ status: 204 }] },
      ]);
      await client.deletePullRequestComment({
        ...key,
        provider,
        ...(source === 'hint' ? { pullNumber: 11 } : {}),
      });
      expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET', 'DELETE']);
      for (const c of mock.calls.slice(1, 3))
        expect(new URL(c.url).searchParams.get('comment_type')).toBe('pr_comment');
    },
  );
  it.each([true, false])(
    'requires disjoint native views when list rows are untyped (overlap=%s)',
    async (overlap) => {
      const { client, mock } = buildClient({}, [
        { match: '/pulls/comments/23', method: 'GET', responses: [jsonResponse(row)] },
        { match: 'comment_type=pr_comment', responses: [jsonResponse([row])] },
        { match: 'comment_type=diff_comment', responses: [jsonResponse(overlap ? [row] : [])] },
        { match: '/pulls/comments/23', method: 'DELETE', responses: [{ status: 204 }] },
      ]);
      const result = client.deletePullRequestComment({ ...key, provider, pullNumber: 11 });
      if (overlap) await expect(result).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      else await expect(result).resolves.toBeUndefined();
      expect(mock.calls.filter((c) => c.method === 'DELETE')).toHaveLength(overlap ? 0 : 1);
    },
  );
  it.each([
    `${api}${repo}/pulls/12`,
    `https://foreign.invalid${repo}/pulls/11`,
    `${api}/repos/o/other/pulls/11`,
  ])('does not substitute the hint for a conflicting upstream link', async (pull_request_url) => {
    const { client, mock } = buildClient({}, [
      { match: '/pulls/comments/23', responses: [jsonResponse({ ...row, pull_request_url })] },
    ]);
    await expect(
      client.deletePullRequestComment({ ...key, provider, pullNumber: 11 }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
  });
  it('refuses invalid parent hints before reading', async () => {
    const { client, mock } = buildClient();
    await expect(
      client.getPullRequestComment({ ...key, provider, pullNumber: 0 }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(mock.calls).toHaveLength(0);
  });
});
