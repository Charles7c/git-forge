import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const row = { id: 23, body: 'review', created_at: '2026-01-01T00:00:00Z' };
const pull = {
  number: 8,
  title: 'old',
  body: 'before',
  state: 'open',
  base: { ref: 'main', sha: 'a' },
  head: { ref: 'dev', sha: 'b' },
};
const base = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}`;
const ref = { ...REPO, commentId: 23 };

describe.each(['gitee', 'atomgit'] as const)('%s ordinary PR comment identity', (provider) => {
  it.each([
    { comment_type: 'diff_comment', position: { new_line: 4 } },
    { comment_type: 'pr_comment', position: { position_type: 'text', new_line: 4 } },
    {},
    { id: 24, comment_type: 'pr_comment' },
  ])('refuses an unproven comment without mutation (%o)', async (evidence) => {
    const { client, mock } = buildClient({}, [
      { match: '/pulls/comments/23', responses: [jsonResponse({ ...row, ...evidence })] },
    ]);
    for (const operation of ['get', 'update', 'delete'] as const)
      await expect(
        client[`${operation}PullRequestComment`]({ ...ref, provider, body: 'edit' }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('excludes review rows even when the server ignores the requested filter', async () => {
    const { client, mock } = buildClient({}, [
      {
        match: '/pulls/8/comments',
        responses: [
          jsonResponse([
            { ...row, comment_type: 'pr_comment' },
            { ...row, id: 24, comment_type: 'diff_comment', position: { new_line: 4 } },
          ]),
        ],
      },
    ]);
    expect(
      (await client.listPullRequestComments({ provider, ...REPO, number: 8 })).map((c) => c.id),
    ).toEqual([23]);
    expect(new URL(mock.calls[0]!.url).searchParams.get('comment_type')).toBe('pr_comment');
  });
});

it.each(['Issue', 'PullRequest'] as const)(
  'GitHub %s tools must check the authoritative parent type before writing',
  async (kind) => {
    const parent = {
      number: 8,
      url: `${base}/issues/8`,
      id: 81,
      title: 'parent',
      state: 'open',
      ...(kind === 'Issue' ? { pull_request: { url: `${base}/pulls/8` } } : {}),
    };
    const { client, mock } = buildClient({}, [
      {
        match: '/issues/comments/23',
        responses: [jsonResponse({ ...row, issue_url: `${base}/issues/8` })],
      },
      { match: '/issues/8', responses: [jsonResponse(parent)] },
    ]);
    for (const op of ['get', 'update', 'delete'] as const)
      await expect(
        client[`${op}${kind}Comment`]({ ...ref, provider: 'github', body: 'edit' }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.every((c) => c.method === 'GET')).toBe(true);
  },
);

it.each([202, 200])(
  'does not confirm an AtomGit PR edit from a pending or stale result (%i)',
  async (status) => {
    const { client, mock } = buildClient({}, [
      {
        match: '/pulls/8',
        method: 'PATCH',
        responses: [
          jsonResponse(status === 202 ? { pending: true } : { title: 'edited' }, { status }),
        ],
      },
      { match: '/pulls/8', method: 'GET', responses: [jsonResponse(pull)] },
    ]);
    await expect(
      client.updatePullRequest({ ...REPO, provider: 'atomgit', number: 8, title: 'edited' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(status === 202 ? ['PATCH'] : ['PATCH', 'GET']);
  },
);

it('does not treat a nonempty AtomGit delete error document as an acknowledgement', async () => {
  const { client } = buildClient({}, [
    { match: '/labels/bug', responses: [jsonResponse({ error: 'not_deleted', pending: true })] },
  ]);
  await expect(
    client.deleteLabel({ ...REPO, provider: 'atomgit', name: 'bug' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 200 });
});

it('uses exact AtomGit label names for catalog lookup and patch response identity', async () => {
  const label = { name: 'bug', color: '#ff0000' };
  const { client } = buildClient({}, [
    { match: '/labels/Bug', responses: [jsonResponse(label)] },
    { match: '/labels?', responses: [jsonResponse([label])] },
  ]);
  const key = { ...REPO, provider: 'atomgit' as const, name: 'Bug' };
  await expect(client.getLabel(key)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(client.updateLabel({ ...key, color: 'f00' })).rejects.toMatchObject({
    code: 'PROVIDER_ERROR',
  });
});

it.each(['github', 'gitee', 'atomgit'] as const)(
  '%s refuses unsafe catalog names throughout the lifecycle without HTTP',
  async (provider) => {
    const { client, mock } = buildClient({}, [
      { match: '/labels', responses: [jsonResponse([{ name: 'price%25off', color: '00ff00' }])] },
    ]);
    const key = { provider, ...REPO, name: 'price%25off', color: '0f0' };
    for (const invoke of [
      () => client.createLabel(key),
      () => client.ensureLabel(key),
      () => client.getLabel(key),
      () => client.updateLabel({ ...key, name: 'old', newName: key.name }),
      () => client.deleteLabel(key),
    ]) {
      await expect(invoke()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(mock.calls).toHaveLength(0);
  },
);

it.each(['github', 'gitee', 'atomgit'] as const)(
  '%s requires a real label colour in an update read-back',
  async (provider) => {
    const { client, mock } = buildClient({}, [
      { match: '/labels/bug', method: 'PATCH', responses: [{ status: 204 }] },
      {
        match: '/labels',
        method: 'GET',
        responses: [jsonResponse(provider === 'atomgit' ? [{ name: 'bug' }] : { name: 'bug' })],
      },
    ]);
    await expect(
      client.updateLabel({ provider, ...REPO, name: 'bug', color: '#ededed' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['PATCH', 'GET']);
  },
);

it('AtomGit refuses an unchanged spelling on a case-only rename', async () => {
  const { client } = buildClient({}, [
    { match: '/labels/bug', responses: [jsonResponse({ name: 'bug', color: 'ff0000' })] },
  ]);
  await expect(
    client.updateLabel({ ...REPO, provider: 'atomgit', name: 'bug', newName: 'Bug' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
});

it.each(['gitee', 'atomgit'] as const)(
  '%s cannot confirm comment edit from pending or stale data',
  async (provider) => {
    for (const status of [202, 200, 204]) {
      const { client, mock } = buildClient({}, [
        {
          match: '/issues/comments/23',
          method: 'PATCH',
          responses: [status === 204 ? { status } : jsonResponse(row, { status })],
        },
        { match: '/issues/comments/23', method: 'GET', responses: [jsonResponse(row)] },
      ]);
      await expect(
        client.updateIssueComment({ ...ref, provider, body: 'new text' }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      expect(mock.calls.map((c) => c.method)).toEqual(
        status === 204 ? ['PATCH', 'GET'] : ['PATCH'],
      );
    }
  },
);

it('attributes a stale comment read-back to the GET that returned the old body', async () => {
  const { client } = buildClient({}, [
    {
      match: '/issues/comments/23',
      method: 'PATCH',
      responses: [{ status: 204, headers: { 'x-request-id': 'patch' } }],
    },
    {
      match: '/issues/comments/23',
      method: 'GET',
      responses: [jsonResponse(row, { headers: { 'x-request-id': 'readback' } })],
    },
  ]);
  await expect(
    client.updateIssueComment({ ...ref, provider: 'atomgit', body: 'new' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 200, requestId: 'readback' });
});
