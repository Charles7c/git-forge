import { TEST_TOKEN } from '../helpers/expectError.js';
import { describe, expect, it } from 'vitest';
import { buildClient } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';
import type { Provider } from '../../src/index.js';

const ref = { owner: 'sample', repo: 'kit', number: 7 };
const origin = 'https://git.example.invalid';
function setup(provider: Provider, baseUrl: string, html_url: string, webBaseUrl?: string) {
  const url = `${baseUrl}/repos/sample/kit/issues/7`;
  const entity = { id: 71, number: 7, state: 'open', title: 't', labels: [], url, html_url };
  return buildClient({ [provider]: { baseUrl, webBaseUrl, token: TEST_TOKEN } }, [
    { method: 'GET', match: url, responses: [jsonResponse(entity)] },
    {
      method: 'PATCH',
      match: provider === 'github' ? url : `${baseUrl}/repos/sample/issues/7`,
      responses: [jsonResponse({ ...entity, state: 'closed' })],
    },
  ]);
}

describe('Issue identity with API-only installations', () => {
  it.each([undefined, origin])(
    'GHES /api/v3 accepts the same ordinary Issue, webBaseUrl=%s',
    async (webBaseUrl) => {
      const baseUrl = `${origin}/api/v3`;
      const { client, mock } = setup(
        'github',
        baseUrl,
        `${origin}/sample/kit/issues/7`,
        webBaseUrl,
      );
      await expect(
        client.updateIssue({ ...ref, provider: 'github', state: 'closed' }),
      ).resolves.toMatchObject({ number: '7', state: 'closed' });
      expect(mock.calls.map((c) => [c.method, c.url])).toEqual([
        ['GET', `${baseUrl}/repos/sample/kit/issues/7`],
        ['PATCH', `${baseUrl}/repos/sample/kit/issues/7`],
      ]);
    },
  );
  it.each(['gitee', 'atomgit'] as const)(
    '%s /api/v5 accepts the configured installation web mount, not an arbitrary origin',
    async (provider) => {
      const baseUrl = `${origin}/forge/api/v5`;
      const { client, mock } = setup(provider, baseUrl, `${origin}/forge/sample/kit/issues/7`);
      await expect(
        client.updateIssue({ ...ref, provider, state: 'closed' }),
      ).resolves.toMatchObject({ state: 'closed', native_state: 'closed' });
      expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    },
  );
  it.each(['github', 'atomgit'] as const)(
    '%s explicit webBaseUrl takes precedence over a different API origin',
    async (provider) => {
      const baseUrl = `${origin}/api/${provider === 'github' ? 'v3' : 'v5'}`;
      const { client, mock } = setup(
        provider,
        baseUrl,
        `${origin}/sample/kit/issues/7`,
        'https://ui.example.invalid',
      );
      await expect(client.updateIssue({ ...ref, provider, state: 'closed' })).rejects.toMatchObject(
        { code: 'PROVIDER_ERROR' },
      );
      expect(mock.calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    },
  );
});

it('GHES without a web override refuses github.com even for the same owner, repo and number', async () => {
  const { client, mock } = setup(
    'github',
    `${origin}/api/v3`,
    'https://github.com/sample/kit/issues/7',
  );
  await expect(
    client.updateIssue({ ...ref, provider: 'github', state: 'closed' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});

it.each([
  '/sample/kit/pull/7',
  '/sample/other/issues/7',
  '/sample/kit/issues/8',
  '/sample/kit/issues/7?redirect=1',
])('GHES refuses contradictory web evidence (%s)', async (suffix) => {
  const { client, mock } = setup('github', `${origin}/api/v3`, origin + suffix);
  await expect(
    client.updateIssue({ ...ref, provider: 'github', state: 'closed' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
it.each([
  'https://foreign.invalid/forge/sample/kit/issues/7',
  `${origin}/sample/kit/issues/7`,
  `${origin}:8443/forge/sample/kit/issues/7`,
])('does not escape a mounted GHES web root (%s)', async (link) => {
  const { client, mock } = setup('github', `${origin}/forge/api/v3`, link);
  await expect(
    client.updateIssue({ ...ref, provider: 'github', state: 'closed' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
it.each([
  ['https://api.github.com', 'https://github.com/sample/kit/issues/7', undefined],
  [`${origin}/forge/api/v3`, `${origin}/forge/sample/kit/issues/7`, undefined],
  [
    `${origin}/forge/api/v3`,
    'https://ui.example.invalid/private/sample/kit/issues/7',
    'https://ui.example.invalid/private',
  ],
  [`${origin}/proxy`, 'https://github.com/sample/kit/issues/7', undefined],
] as const)(
  'preserves public, mounted and explicitly split-front-end setups (%s, %s)',
  async (baseUrl, link, web) => {
    const { client, mock } = setup('github', baseUrl, link, web);
    await expect(
      client.updateIssue({ ...ref, provider: 'github', state: 'closed' }),
    ).resolves.toMatchObject({ state: 'closed' });
    expect(mock.calls.map((c) => [c.method, c.url])).toEqual([
      ['GET', baseUrl + '/repos/sample/kit/issues/7'],
      ['PATCH', baseUrl + '/repos/sample/kit/issues/7'],
    ]);
  },
);
it('retains legacy AtomGit API-origin permalinks for a nonstandard proxy without a UI override', async () => {
  const { client, mock } = setup('atomgit', `${origin}/gateway`, `${origin}/sample/kit/issues/7`);
  expect(await client.updateIssue({ ...ref, provider: 'atomgit', state: 'closed' })).toMatchObject({
    native_state: 'closed',
  });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
});

describe('AtomGit native Issue receipt', () => {
  const target = {
    provider: 'atomgit',
    owner: 'qa',
    repo: 'alpha',
    number: '00205',
    title: 't',
    state: 'closed',
  } as const;
  const publicApi = 'https://api.atomgit.com/api/v5';
  const privateApi = `${origin}/forge/api/v5`;
  async function receipt(
    html_url: string,
    options: { baseUrl?: string; webBaseUrl?: string; url?: string } = {},
  ) {
    const { baseUrl, webBaseUrl, url } = options;
    const patch = `${baseUrl ?? publicApi}/repos/qa/issues/00205`;
    const { client, mock } = buildClient({ atomgit: { baseUrl, webBaseUrl, token: TEST_TOKEN } }, [
      {
        method: 'PATCH',
        match: patch,
        responses: [
          jsonResponse({ number: '00205', state: 'closed', title: 't', labels: [], html_url, url }),
        ],
      },
    ]);
    const [result] = await Promise.allSettled([client.updateIssue(target)]);
    // A returned link is evidence only, including when confirmation fails after PATCH.
    expect(mock.calls.map((c) => [c.method, c.url, c.json])).toEqual([
      ['PATCH', patch, { repo: 'alpha', title: 't', state: 'close' }],
    ]);
    return result;
  }
  it.each(['https://atomgit.com', 'https://gitcode.com', 'https://api.atomgit.com'])(
    'accepts both exact Issue routes at the public web root %s',
    async (web) => {
      for (const segment of ['issues', '-/issues']) {
        const result = await receipt(`${web}/qa/alpha/${segment}/00205`);
        expect(result).toMatchObject({
          status: 'fulfilled',
          value: { number: '00205', state: 'closed', native_state: 'closed' },
        });
      }
    },
  );
  it('accepts the exact private installation mount and explicit web root', async () => {
    for (const [baseUrl, webBaseUrl, root] of [
      [privateApi, undefined, `${origin}/forge`],
      [privateApi, `${origin}/ui`, `${origin}/ui`],
    ] as const) {
      expect(
        await receipt(`${root}/qa/alpha/-/issues/00205`, { baseUrl, webBaseUrl }),
      ).toMatchObject({ status: 'fulfilled', value: { number: '00205' } });
    }
  });
  it.each([
    'https://gitcode.com/QA/alpha/issues/00205',
    'https://atomgit.com/qa/beta/-/issues/00205',
    'https://gitcode.com/qa/alpha/issues/205',
    'https://atomgit.com/qa/alpha/-/issues/00205/',
    'https://atomgit.com/qa/alpha/-/merge_requests/00205',
    'https://gitcode.com/qa/alpha/pulls/00205',
    'https://atomgit.com/qa/alpha/extra/-/issues/00205',
    'https://gitcode.com/qa/alpha/issues/00205?q=1',
    'http://atomgit.com/qa/alpha/issues/00205',
    'https://gitcode.com:8443/qa/alpha/issues/00205',
    'https://gitcode.com.example.invalid/qa/alpha/issues/00205',
    'https://qa@atomgit.com/qa/alpha/issues/00205',
  ])('rejects conflicting web evidence without replaying PATCH (%s)', async (link) => {
    expect(await receipt(link)).toMatchObject({
      status: 'rejected',
      reason: { code: 'PROVIDER_ERROR' },
    });
  });
  it.each([
    [privateApi, undefined, 'https://gitcode.com'],
    [privateApi, undefined, 'https://atomgit.com'],
    [`${origin}/gateway`, undefined, 'https://atomgit.com'],
    [privateApi, undefined, origin],
    [publicApi, 'https://atomgit.com', 'https://gitcode.com'],
    [privateApi, `${origin}/ui`, `${origin}/forge`],
  ] as const)(
    'does not import a foreign web root for %s, %s (%s)',
    async (baseUrl, webBaseUrl, web) => {
      expect(await receipt(`${web}/qa/alpha/issues/00205`, { baseUrl, webBaseUrl })).toMatchObject({
        status: 'rejected',
        reason: { code: 'PROVIDER_ERROR' },
      });
    },
  );
  it.each([
    [`${origin}/gateway`, undefined, origin, `${origin}/gateway`, true],
    [`${origin}/gateway`, undefined, origin, 'https://atomgit.com/gateway', false],
    [publicApi, undefined, 'https://atomgit.com', 'https://atomgit.com/api/v5', true],
    [
      `${origin}/gateway`,
      'https://ui.example.invalid/tenant',
      'https://ui.example.invalid/tenant',
      'https://ui.example.invalid/gateway',
      true,
    ],
  ] as const)(
    'pins API self-link origins for %s (web=%s, alias=%s / %s)',
    async (baseUrl, webBaseUrl, web, alias, accepted) => {
      const result = await receipt(`${web}/qa/alpha/issues/00205`, {
        baseUrl,
        webBaseUrl,
        url: `${alias}/repos/qa/alpha/issues/00205`,
      });
      expect(result).toMatchObject(
        accepted
          ? { status: 'fulfilled', value: { number: '00205' } }
          : { status: 'rejected', reason: { code: 'PROVIDER_ERROR' } },
      );
    },
  );
  it.each([
    'https://gitcode.com/api/v5/repos/qa/alpha/issues/00205',
    `${publicApi}/repos/qa/alpha/-/issues/00205`,
  ])('never treats web aliases or web path syntax as API self-links (%s)', async (url) => {
    expect(await receipt('https://atomgit.com/qa/alpha/issues/00205', { url })).toMatchObject({
      status: 'rejected',
      reason: { code: 'PROVIDER_ERROR' },
    });
  });
});

it('does not use the inferred Issue identity root to render Branch.html_url', async () => {
  const api = `${origin}/api/v3`;
  const { client, mock } = buildClient({ github: { baseUrl: api, token: TEST_TOKEN } }, [
    {
      match: `${api}/repos/sample/kit/branches`,
      method: 'GET',
      responses: [jsonResponse([{ name: 'main', commit: { sha: 'abc' } }])],
    },
  ]);
  const branches = await client.listBranches({ provider: 'github', owner: 'sample', repo: 'kit' });
  expect(branches[0]?.html_url).toBe('https://github.com/sample/kit/tree/main');
  expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
});
it('verifies Gitee repository .git web links with the same inferred tenant mount as the Issue', async () => {
  const web = `${origin}/forge`,
    api = `${web}/api/v5`;
  const { client, mock } = buildClient({ gitee: { baseUrl: api, token: TEST_TOKEN } }, [
    {
      match: `${api}/repos/sample/issues/7`,
      method: 'PATCH',
      responses: [
        jsonResponse({
          number: '7',
          state: 'closed',
          labels: [],
          title: 't',
          html_url: `${web}/sample/kit/issues/7`,
          repository: { html_url: `${web}/sample/kit.git` },
        }),
      ],
    },
  ]);
  expect(await client.updateIssue({ ...ref, provider: 'gitee', state: 'closed' })).toMatchObject({
    number: '7',
    state: 'closed',
  });
  expect(mock.calls.map((c) => c.method)).toEqual(['PATCH']);
});
