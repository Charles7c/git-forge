import { describe, expect, it } from 'vitest';
import { buildClient } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const ref = { owner: 'sample', repo: 'kit', number: 7 };
const path = '/repos/sample/kit/issues/7';
const base = {
  id: 71,
  number: 7,
  state: 'open',
  title: 'Original title',
  labels: [{ name: 'keep' }],
};
const github = {
  ...base,
  url: 'https://api.github.com/repos/Sample/Kit/issues/7',
  html_url: 'https://github.com/Sample/Kit/issues/7',
};
const atom = {
  ...base,
  number: '7',
  url: 'https://api.atomgit.com/api/v5/repos/sample/kit/issues/7',
  html_url: 'https://atomgit.com/sample/kit/issues/7',
  repository: { full_name: 'sample/kit', path: 'kit' },
};

describe('Hub Issue identity before writes', () => {
  it.each([
    { repository: { full_name: 'sample/other', path: 'other' } },
    { repository: { full_name: 'someone/kit', path: 'kit' } },
    { url: 'https://api.atomgit.com/api/v5/repos/sample/other/issues/7' },
    { html_url: 'https://atomgit.com/sample/other/issues/7' },
    { html_url: 'https://atomgit.com/sample/kit/issues/8' },
  ])('never copies an AtomGit title from another Issue (%o)', async (mismatch) => {
    const other = { ...atom, ...mismatch, title: 'other repo title' };
    const { client, mock } = buildClient({}, [
      { method: 'GET', match: path, responses: [jsonResponse(other)] },
      {
        method: 'PATCH',
        match: '/repos/sample/issues/7',
        responses: [jsonResponse({ ...other, state: 'closed' })],
      },
    ]);
    await expect(
      client.updateIssue({ ...ref, provider: 'atomgit', state: 'closed' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
  });
  it.each([
    { pull_request: { url: 'https://api.github.com/repos/sample/kit/pulls/7' } },
    { pull_request: null },
    { pull_request: {} },
    { html_url: 'https://github.com/sample/kit/pull/7' },
    { url: 'https://api.github.com/repos/sample/other/issues/7' },
    { id: null },
    { state: undefined },
  ])('cannot clear PR labels or act on an ambiguous GitHub target (%o)', async (evidence) => {
    const { client, mock } = buildClient({}, [
      { method: 'GET', match: path, responses: [jsonResponse({ ...github, ...evidence })] },
      { method: 'PATCH', match: path, responses: [jsonResponse({ ...github, labels: [] })] },
    ]);
    await expect(
      client.updateIssue({ ...ref, provider: 'github', labels: [] }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
  });
  it('verifies a canonical GitHub Issue before clearing labels and writes only once', async () => {
    const { client, mock } = buildClient({}, [
      { method: 'GET', match: path, responses: [jsonResponse(github)] },
      { method: 'PATCH', match: path, responses: [jsonResponse({ ...github, labels: [] })] },
    ]);
    expect(await client.updateIssue({ ...ref, provider: 'github', labels: [] })).toMatchObject({
      number: '7',
      labels: [],
    });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
    expect(mock.calls[1]!.json).toEqual({ labels: [] });
  });
  it.each(['atomgit', 'gitee', 'github'] as const)(
    '%s does not report a cross-repository patch response as its own',
    async (provider) => {
      const { client, mock } = buildClient({}, [
        { method: 'GET', match: path, responses: [jsonResponse(github)] },
        {
          method: 'PATCH',
          match: '/issues/7',
          responses: [
            jsonResponse({ ...base, repository: { full_name: 'other/kit' }, state: 'closed' }),
          ],
        },
      ]);
      await expect(
        client.updateIssue({ ...ref, provider, title: base.title, state: 'closed' }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    },
  );
});

describe('AtomGit native opened', () => {
  const entity = {
    ...atom,
    state: 'opened',
    repository: { full_name: 'sample / kit', path: 'kit' },
  };
  it('normalizes detail without rewriting the native state', async () => {
    const { client } = buildClient({}, [
      { match: path, method: 'GET', responses: [jsonResponse(entity)] },
    ]);
    expect(await client.getIssue({ ...ref, provider: 'atomgit' })).toMatchObject({
      state: 'open',
      native_state: 'opened',
    });
  });
  it('accepts opened in a strict listing alongside closed', async () => {
    const { client } = buildClient({}, [
      {
        match: '/issues?',
        responses: [jsonResponse([entity, { ...entity, number: 8, state: 'closed' }])],
      },
    ]);
    const results = await client.listIssues({ ...ref, provider: 'atomgit', requireComplete: true });
    expect(results.map((x) => [x.number, x.state, x.native_state])).toEqual([
      ['7', 'open', 'opened'],
      ['8', 'closed', 'closed'],
    ]);
  });
  it.each([false, true])(
    'confirms reopen from native facts, including post-ack GET (empty=%s)',
    async (empty) => {
      const { client, mock } = buildClient({}, [
        {
          method: 'GET',
          match: path,
          responses: [jsonResponse({ ...entity, state: 'closed' }), jsonResponse(entity)],
        },
        {
          method: 'PATCH',
          match: '/repos/sample/issues/7',
          responses: [empty ? { status: 200 } : jsonResponse(entity)],
        },
      ]);
      expect(
        await client.updateIssue({ ...ref, provider: 'atomgit', state: 'open' }),
      ).toMatchObject({ state: 'open', native_state: 'opened', title: entity.title });
      expect(mock.calls.map((c) => c.method)).toEqual(
        empty ? ['GET', 'PATCH', 'GET'] : ['GET', 'PATCH'],
      );
      expect(mock.calls[1]!.json).toEqual({ repo: 'kit', title: entity.title, state: 'reopen' });
    },
  );
});

it('GitHub accepts a padded positive safe decimal but returns the provider number', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: '/issues/0007', responses: [jsonResponse(github)] },
    {
      method: 'PATCH',
      match: '/issues/0007',
      responses: [jsonResponse({ ...github, state: 'closed' })],
    },
  ]);
  expect(
    await client.updateIssue({ ...ref, number: '0007', provider: 'github', state: 'closed' }),
  ).toMatchObject({ number: '7', state: 'closed' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
});
it('does not confirm another GitHub label ID under the requested spelling', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: path, responses: [jsonResponse(github)] },
    { method: 'GET', match: '/labels?', responses: [jsonResponse([{ name: 'docs', id: 71 }])] },
    {
      method: 'PATCH',
      match: path,
      responses: [jsonResponse({ ...github, labels: [{ name: 'docs', id: 99 }] })],
    },
  ]);
  await expect(
    client.updateIssue({ ...ref, provider: 'github', labels: ['docs'] }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  const writes = mock.calls.filter((c) => c.method === 'PATCH');
  expect(writes).toHaveLength(1);
  expect(writes[0]!.json).toEqual({ labels: [{ id: 71 }] });
});

it.each(['github', 'gitee', 'atomgit'] as const)(
  '%s sends at most one Issue PATCH even when the transport opts in to write retries',
  async (provider) => {
    const { client, mock } = buildClient({ retry: { writes: true, maxRetries: 2 } }, [
      { method: 'GET', match: path, responses: [jsonResponse(github)] },
      {
        method: 'PATCH',
        match: '/issues/7',
        responses: [jsonResponse({ message: 'unavailable' }, { status: 503 })],
      },
    ]);
    await expect(
      client.updateIssue({ ...ref, provider, title: 'intended', state: 'closed' }),
    ).rejects.toMatchObject({ status: 503 });
    expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  },
);

it.each(['github', 'gitee', 'atomgit'] as const)(
  '%s checks supplied repository URL, name and slug even on successful receipts',
  async (provider) => {
    const root =
      provider === 'github'
        ? 'https://api.github.com'
        : provider === 'gitee'
          ? 'https://gitee.com/api/v5'
          : 'https://api.atomgit.com/api/v5';
    for (const evidence of [
      { repository_url: `${root}/repos/sample/other` },
      { url: `${root}/repos/sample/other/issues/7` },
      {
        repository:
          provider === 'github'
            ? { full_name: 'Sample/Kit', name: 'other' }
            : { full_name: 'sample/kit', path: 'other' },
      },
    ]) {
      const { client, mock } = buildClient({}, [
        { method: 'GET', match: path, responses: [jsonResponse(github)] },
        {
          method: 'PATCH',
          match: '/issues/7',
          responses: [jsonResponse({ ...base, ...evidence, state: 'closed' })],
        },
      ]);
      await expect(
        client.updateIssue({ ...ref, provider, title: base.title, state: 'closed' }),
      ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    }
  },
);
it('accepts matching GitHub label IDs in a different receipt order', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: path, responses: [jsonResponse(github)] },
    {
      match: '/labels?',
      responses: [
        jsonResponse([
          { id: 71, name: 'docs' },
          { id: 8, name: 'bug' },
        ]),
      ],
    },
    {
      method: 'PATCH',
      match: path,
      responses: [
        jsonResponse({
          ...github,
          labels: [
            { name: 'bug', id: 8 },
            { name: 'docs', id: 71 },
          ],
        }),
      ],
    },
  ]);
  expect(
    await client.updateIssue({ ...ref, provider: 'github', labels: ['docs', 'bug'] }),
  ).toMatchObject({ labels: ['bug', 'docs'] });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'PATCH']);
});
it.each(['+7', '7e0', '7.0', '0x7', ' 7', '9007199254740992', '0'])(
  'GitHub never coerces an unsafe or nondecimal input %s',
  async (number) => {
    const { client, mock } = buildClient();
    await expect(
      client.updateIssue({ ...ref, number, provider: 'github', labels: [] }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(mock.calls).toHaveLength(0);
  },
);
it('cannot turn unknown fields into repository identity evidence for the title read', async () => {
  const { client, mock } = buildClient({}, [
    {
      method: 'GET',
      match: path,
      responses: [
        jsonResponse({
          ...base,
          repository: { display: 'sample/kit' },
          claimed_repo: 'sample/kit',
        }),
      ],
    },
  ]);
  await expect(
    client.updateIssue({ ...ref, provider: 'atomgit', state: 'closed' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
it('accepts AtomGit official API-host web permalink and spaced full name, keeping opened verbatim', async () => {
  const fact = {
    ...base,
    number: 7,
    state: 'opened',
    html_url: 'https://api.atomgit.com/sample/kit/issues/7',
    repository: { full_name: 'sample / kit', path: 'kit' },
  };
  const { client, mock } = buildClient({}, [
    { match: path, method: 'GET', responses: [jsonResponse(fact)] },
    { match: '/repos/sample/issues/7', method: 'PATCH', responses: [jsonResponse(fact)] },
  ]);
  expect(await client.updateIssue({ ...ref, provider: 'atomgit', state: 'open' })).toMatchObject({
    native_state: 'opened',
    state: 'open',
  });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
});

it('a shared GitHub API self URL alone does not distinguish a truncated PR from an ordinary Issue', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: path, responses: [jsonResponse({ ...github, html_url: undefined })] },
    { method: 'PATCH', match: path, responses: [jsonResponse({ ...github, labels: [] })] },
  ]);
  await expect(
    client.updateIssue({ ...ref, provider: 'github', labels: [] }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
