import { expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';
const p = { ...REPO, commentId: 101 },
  row = { id: 101, body: 'hello', created_at: '2026-01-01T00:00:00Z' };
const repo = `/repos/${REPO.owner}/${REPO.repo}`;
const api = `https://api.github.com${repo}`;
const web = `https://github.com/${REPO.owner}/${REPO.repo}`;
const parent = (prefix: string) => ({
  number: 11,
  id: 21,
  url: `${prefix}/issues/11`,
  title: 'pr',
  state: 'open',
  pull_request: { url: `${prefix}/pulls/11` },
});
it('never deletes a nested AtomGit diff reply appearing at the root of the ordinary view', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: '/pulls/comments/101', responses: [jsonResponse(row)] },
    { match: 'comment_type=pr_comment', responses: [jsonResponse([row])] },
    {
      match: 'comment_type=diff_comment',
      responses: [
        jsonResponse([
          { ...row, id: 100, comment_type: 'diff_comment', resolved: true, reply: [row] },
        ]),
      ],
    },
    { method: 'DELETE', match: '/comments/101', responses: [{ status: 204 }] },
  ]);
  await expect(
    client.deletePullRequestComment({ ...p, provider: 'atomgit', pullNumber: 11 }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
});
it('refuses conflicting GitHub HTML parent and API parent before a write', async () => {
  const { client, mock } = buildClient({}, [
    {
      method: 'GET',
      match: '/issues/comments/101',
      responses: [
        jsonResponse({
          ...row,
          issue_url: `${api}/issues/11`,
          html_url: `${web}/pull/12#issuecomment-101`,
        }),
      ],
    },
    { match: '/issues/11', responses: [jsonResponse(parent(api))] },
    { method: 'DELETE', match: '/comments/101', responses: [{ status: 204 }] },
  ]);
  await expect(client.deletePullRequestComment({ ...p, provider: 'github' })).rejects.toMatchObject(
    { code: 'PROVIDER_ERROR' },
  );
  expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
});
it('refuses a Gitee self URL that identifies another repository', async () => {
  const { client, mock } = buildClient({}, [
    {
      method: 'GET',
      match: '/pulls/comments/101',
      responses: [
        jsonResponse({
          ...row,
          comment_type: 'pr_comment',
          pull_request_url: `https://gitee.com/api/v5${repo}/pulls/11`,
          url: `https://gitee.com/api/v5/repos/${REPO.owner}/other/pulls/comments/101`,
        }),
      ],
    },
    { method: 'DELETE', match: '/comments/101', responses: [{ status: 204 }] },
  ]);
  await expect(client.deletePullRequestComment({ ...p, provider: 'gitee' })).rejects.toMatchObject({
    code: 'PROVIDER_ERROR',
  });
  expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
});
it('does not treat a 202 label page as a completed catalog', async () => {
  const { client } = buildClient({}, [
    { match: '/labels?', responses: [jsonResponse([], { status: 202 })] },
  ]);
  await expect(
    client.getLabel({ ...REPO, provider: 'atomgit', name: 'bug' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 202 });
});
it('accepts canonical GitHub owner/repo case without case-folding the rest of the path', async () => {
  const prefix = `https://api.github.com/repos/${REPO.owner.toUpperCase()}/${REPO.repo.toUpperCase()}`;
  const { client, mock } = buildClient({}, [
    {
      method: 'GET',
      match: '/comments/101',
      responses: [
        jsonResponse({
          ...row,
          url: `${prefix}/issues/comments/101`,
          issue_url: `${prefix}/issues/11`,
        }),
      ],
    },
    { match: '/issues/11', responses: [jsonResponse(parent(prefix))] },
  ]);
  expect(await client.getPullRequestComment({ ...p, provider: 'github' })).toMatchObject({
    id: 101,
  });
  expect(mock.calls).toHaveLength(2);
});

it.each([{ reply: {} }, { reply: [{}] }, { reply: [{ id: 88, reply: [{ id: 'bad' }] }] }])(
  'rejects malformed nested review evidence without PATCH or DELETE',
  async (tree) => {
    const { client, mock } = buildClient({}, [
      { method: 'GET', match: '/pulls/comments/101', responses: [jsonResponse(row)] },
      { match: 'comment_type=pr_comment', responses: [jsonResponse([row])] },
      {
        match: 'comment_type=diff_comment',
        responses: [jsonResponse([{ id: 100, comment_type: 'diff_comment', ...tree }])],
      },
    ]);
    await expect(
      client.updatePullRequestComment({
        ...p,
        provider: 'atomgit',
        pullNumber: 11,
        body: 'edited',
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
  },
);
it.each([`${api}/Issues/11`, `${api}/issues/011`, `${api}/issues/11?q=1`])(
  'does not case-fold or normalize endpoint syntax',
  async (issue_url) => {
    const { client, mock } = buildClient({}, [
      { match: '/comments/101', responses: [jsonResponse({ ...row, issue_url })] },
    ]);
    await expect(
      client.deletePullRequestComment({ ...p, provider: 'github' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
  },
);
it('validates every optional Gitee self-link even when the primary links are valid', async () => {
  const root = `https://gitee.com/api/v5${repo}`;
  const detail = {
    ...row,
    comment_type: 'pr_comment',
    url: `${root}/pulls/comments/101`,
    pull_request_url: `${root}/pulls/11`,
    _links: { self: { href: `${root}/pulls/comments/99` } },
  };
  const { client, mock } = buildClient({}, [
    { match: '/comments/101', responses: [jsonResponse(detail)] },
  ]);
  await expect(client.deletePullRequestComment({ ...p, provider: 'gitee' })).rejects.toMatchObject({
    code: 'PROVIDER_ERROR',
  });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
it('checks every strict catalog page on an AtomGit 204 label readback', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'PATCH', match: '/labels/bug', responses: [{ status: 204 }] },
    {
      method: 'GET',
      match: '/labels?',
      responses: [
        jsonResponse([{ name: 'new', color: 'aabbcc' }], { headers: { total_page: '2' } }),
        jsonResponse([], { status: 202 }),
      ],
    },
  ]);
  await expect(
    client.updateLabel({ ...REPO, provider: 'atomgit', name: 'bug', newName: 'new' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 202 });
  expect(mock.calls.map((c) => c.method)).toEqual(['PATCH', 'GET', 'GET']);
});
