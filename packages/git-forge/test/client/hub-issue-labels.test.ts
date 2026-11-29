import { githubIssueRoute } from '../helpers/githubIssueRoute.js';
import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';
const providers = ['github', 'gitee', 'atomgit'] as const;
describe.each(providers)('%s Hub label target', (provider) => {
  const ref = { ...REPO, provider, number: '17' };
  const preflight = provider === 'github' ? [githubIssueRoute(17)] : [];
  const issue = {
    repository: { full_name: `${REPO.owner}/${REPO.repo}` },
    number: '17',
    state: 'closed',
    title: 'saved',
    labels: [{ name: 'docs' }, { name: 'bug' }],
  };
  it('checks the whole catalog and submits state and target labels in one PATCH', async () => {
    const { client, mock } = buildClient({}, [
      ...preflight,
      {
        match: '/labels?',
        method: 'GET',
        responses: [
          jsonResponse([{ name: 'bug', id: 7 }], { headers: { total_page: '2' } }),
          jsonResponse([{ name: 'docs', id: 13 }]),
        ],
      },
      { match: '/issues/17', method: 'PATCH', responses: [jsonResponse(issue)] },
    ]);
    const out = await client.updateIssue({
      ...ref,
      title: 'saved',
      state: 'closed',
      labels: ['bug', 'docs'],
    });
    expect(out).toMatchObject({ state: 'closed', labels: ['docs', 'bug'] });
    expect(mock.calls.map((c) => c.method)).toEqual(
      provider === 'github' ? ['GET', 'GET', 'GET', 'PATCH'] : ['GET', 'GET', 'PATCH'],
    );
    const c = mock.calls.at(-1)!;
    expect(provider === 'gitee' ? c.form : c.json).toEqual(
      provider === 'github'
        ? { title: 'saved', state: 'closed', labels: [{ id: 7 }, { id: 13 }] }
        : {
            repo: ref.repo,
            title: 'saved',
            state: provider === 'atomgit' ? 'close' : 'closed',
            labels: 'bug,docs',
          },
    );
  });
  it('does not send a write when a target name is missing', async () => {
    const { client, mock } = buildClient({}, [
      ...preflight,
      { match: '/labels?', responses: [jsonResponse([{ name: 'docs', id: 7 }])] },
      { match: '/issues/17', responses: [jsonResponse(issue)] },
    ]);
    await expect(
      client.updateIssue({ ...ref, title: 'saved', state: 'closed', labels: ['absent'] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mock.calls.map((c) => c.method)).toEqual(
      provider === 'github' ? ['GET', 'GET'] : ['GET'],
    );
  });
  it('does not confirm labels silently ignored, retained or omitted', async () => {
    for (const labels of [[], [{ name: 'docs' }, { name: 'bug' }], undefined]) {
      const { client, mock } = buildClient({}, [
        ...preflight,
        { match: '/labels?', responses: [jsonResponse([{ name: 'docs', id: 7 }])] },
        { method: 'PATCH', match: '/issues/17', responses: [jsonResponse({ ...issue, labels })] },
      ]);
      await expect(
        client.updateIssue({ ...ref, title: 'saved', state: 'closed', labels: ['docs'] }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    }
  });
});
it.each(['gitee', 'atomgit'] as const)(
  '%s rejects ambiguous CSV inputs without reading title or changing state',
  async (provider) => {
    for (const labels of [[], ['has,comma']]) {
      const { client, mock } = buildClient();
      await expect(
        client.updateIssue({ ...REPO, provider, number: 3, state: 'closed', labels }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_ON_PROVIDER' });
      expect(mock.calls).toHaveLength(0);
    }
  },
);
it('GitHub clears explicitly and never splits a comma in an existing name', async () => {
  const { client, mock } = buildClient({}, [
    githubIssueRoute(17),
    { method: 'GET', match: '/labels?', responses: [jsonResponse([{ name: 'a,b', id: 55 }])] },
    {
      method: 'PATCH',
      match: '/issues/17',
      responses: [
        jsonResponse({ id: 7117, number: 17, title: 't', labels: [], state: 'open' }),
        jsonResponse({
          id: 7117,
          number: 17,
          title: 't',
          labels: [{ name: 'a,b' }],
          state: 'open',
        }),
      ],
    },
  ]);
  const p = { ...REPO, provider: 'github' as const, number: 17 };
  await client.updateIssue({ ...p, labels: [] });
  await client.updateIssue({ ...p, labels: ['a,b'] });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH', 'GET', 'GET', 'PATCH']);
  expect(mock.calls[1]!.json).toEqual({ labels: [] });
  expect(mock.calls[4]!.json).toEqual({ labels: [{ id: 55 }] });
});

it.each(['github', 'gitee', 'atomgit'] as const)(
  '%s never writes after a pending second catalog page',
  async (provider) => {
    const { client, mock } = buildClient({}, [
      ...(provider === 'github' ? [githubIssueRoute(1)] : []),
      {
        match: '/labels?',
        responses: [
          jsonResponse([{ id: 1, name: 'bug' }], { headers: { total_page: '2' } }),
          jsonResponse([], { status: 202 }),
        ],
      },
    ]);
    await expect(
      client.updateIssue({ ...REPO, provider, number: 1, labels: ['bug'], state: 'closed' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 202 });
    expect(mock.calls.map((c) => c.method)).toEqual(
      provider === 'github' ? ['GET', 'GET', 'GET'] : ['GET', 'GET'],
    );
  },
);
it.each([
  [{ name: 'bug' }],
  [
    { id: 8, name: 'bug' },
    { id: 9, name: 'bug' },
  ],
  [
    { id: 8, name: 'bug' },
    { id: 8, name: 'other' },
  ],
])('requires an unambiguous existing GitHub label id', async (...rows) => {
  const { client, mock } = buildClient({}, [
    githubIssueRoute(1),
    { match: '/labels?', responses: [jsonResponse(rows)] },
  ]);
  await expect(
    client.updateIssue({ ...REPO, provider: 'github', number: 1, labels: ['bug'] }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
});
