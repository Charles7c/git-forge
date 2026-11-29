import { describe, expect, it } from 'vitest';
import { PROVIDERS, type Provider, type SearchIssuesParams } from '../../src/index.js';
import {
  buildClient,
  buildTokenlessClient,
  EXPECTED_BASE_URLS,
  REPO,
} from '../helpers/clientHarness.js';
import { expectError, expectNoHttp } from '../helpers/expectError.js';
import { loadFixtures } from './contractContext.js';
import type { MockResponseInit } from '../helpers/mockFetch.js';

const params: SearchIssuesParams = { ...REPO, query: '缓存 C++' };
const repoPath = `/repos/${REPO.owner}/${REPO.repo}`;
const gh = { provider: 'github' as const, ...params };
const entry = {
  number: 1,
  title: '缓存 C++',
  state: 'open',
  repository: { full_name: `${REPO.owner}/${REPO.repo}` },
};
const githubPage = (items: unknown[], total = items.length) => ({
  items,
  total_count: total,
  incomplete_results: false,
});
const envelope = (provider: Provider, rows: unknown[], total = rows.length): unknown =>
  provider === 'github' ? githubPage(rows, total) : rows;
function setup(responses: MockResponseInit[]) {
  return buildClient({ readonly: true }, [{ match: /\/issues\?/, responses }]);
}

describe.each(PROVIDERS)('native repository Issue search on %s', (provider) => {
  it('accepts the full native fixture, including repository and self links', async () => {
    const raw = loadFixtures(provider).issue as {
      number: string | number;
      title: string;
      state: string;
      html_url: string;
    };
    const { client, mock } = setup([{ body: envelope(provider, [raw]) }]);
    await expect(
      client.searchIssues({ ...params, provider, query: 'greeting' }),
    ).resolves.toMatchObject([
      {
        provider,
        ...REPO,
        number: String(raw.number),
        title: raw.title,
        state: raw.state,
        html_url: raw.html_url,
      },
    ]);
    expect(mock.calls).toHaveLength(1);
  });

  it('sends native keywords, scope and all states on every page; keeps native numbers', async () => {
    const number = provider === 'github' ? 2 : provider === 'gitee' ? 'IEXA01' : '0002';
    const { client, mock } = setup([
      { body: envelope(provider, [entry], 2), headers: { link: '<?page=2>; rel="next"' } },
      {
        body: envelope(
          provider,
          [{ ...entry, number, state: provider === 'gitee' ? 'rejected' : 'closed' }],
          2,
        ),
      },
    ]);
    const issues = await client.searchIssues({ ...params, provider, maxPages: 2 });
    expect(issues.map((i) => [i.provider, i.owner, i.repo, i.number, i.state])).toEqual([
      [provider, REPO.owner, REPO.repo, '1', 'open'],
      [provider, REPO.owner, REPO.repo, String(number), 'closed'],
    ]);
    expect(mock.calls).toHaveLength(2);
    mock.calls.forEach(({ url, method }, i) => {
      const u = new URL(url);
      expect(method).toBe('GET');
      expect(u.origin + u.pathname).toBe(
        EXPECTED_BASE_URLS[provider] +
          (provider === 'github' ? '/search/issues' : `${repoPath}/issues`),
      );
      expect(Object.fromEntries(u.searchParams)).toEqual({
        page: String(i + 1),
        per_page: '100',
        ...(provider === 'github'
          ? { q: `repo:${REPO.owner}/${REPO.repo} is:issue in:title,body "缓存" "C++"` }
          : { [provider === 'gitee' ? 'q' : 'search']: params.query, state: 'all' }),
      });
    });
  });

  it('distinguishes no matches from HTTP failure', async () => {
    const { client, mock } = setup([
      { body: envelope(provider, []) },
      { status: 403, body: { message: 'forbidden' } },
    ]);
    await expect(client.searchIssues({ ...params, provider })).resolves.toEqual([]);
    await expect(client.searchIssues({ ...params, provider })).rejects.toMatchObject({
      provider,
      status: 403,
    });
    expect(mock.calls).toHaveLength(2);
  });

  it.each([
    ['PR marker', { ...entry, pull_request: {} }],
    ['PR shape', { ...entry, head: {}, base: {} }],
    ['different repo', { ...entry, repository: { full_name: 'other/project' } }],
    ['conflicting self link', { ...entry, html_url: 'https://else.invalid/other/repo/issues/1' }],
    ['missing title', { ...entry, title: undefined }],
    ['invalid number', { ...entry, number: 0 }],
    ['unknown state', { ...entry, state: 'merged' }],
  ])('rejects the whole page on %s before mapping', async (_name, invalid) => {
    const { client } = setup([
      { body: envelope(provider, [entry, invalid]), headers: { 'x-request-id': 'bad-search-row' } },
    ]);
    await expect(client.searchIssues({ ...params, provider })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      provider,
      status: 200,
      requestId: 'bad-search-row',
    });
  });

  it('rejects malformed/pending pages including after an earlier success', async () => {
    for (const bad of [
      { body: { error: 'unexpected' } },
      { status: 202, body: envelope(provider, []) },
    ]) {
      const { client, mock } = setup([
        { body: envelope(provider, [entry], 2), headers: { total_page: '2' } },
        bad,
      ]);
      await expectError(client.searchIssues({ ...params, provider }), {
        code: 'PROVIDER_ERROR',
        provider,
      });
      expect(mock.calls).toHaveLength(2);
    }
  });

  it('rejects on budget without returning collected rows', async () => {
    const { client, mock } = setup([
      { body: envelope(provider, [entry], 2), headers: { total_page: '2' } },
    ]);
    await expectError(client.searchIssues({ ...params, provider, maxPages: 1 }), {
      code: 'PAGINATION_LIMIT',
      provider,
    });
    expect(mock.calls).toHaveLength(1);
  });

  it('refuses invalid inputs before HTTP', async () => {
    const { client, mock } = buildTokenlessClient();
    for (const bad of [
      { query: ' ' },
      { query: 7 as unknown as string },
      { maxPages: 0 },
      { maxPages: 101 },
      { repo: 'a/b' },
    ])
      await expectError(client.searchIssues({ ...params, provider, ...bad }), {
        code: 'INVALID_ARGUMENT',
        provider,
      });
    expectNoHttp(mock);
  });
});

describe.each(['gitee', 'atomgit'] as const)('v5 search count proof on %s', (provider) => {
  const full = Array.from({ length: 100 }, (_, i) => ({ ...entry, number: i + 1 }));
  const headers = { total_page: '2', total_count: '101' };
  const numberedPage = { body: full, headers };

  it('rejects a repeated last hit instead of claiming all 101 distinct matches', async () => {
    const { client, mock } = setup([
      numberedPage,
      { body: [full[99]], headers: { ...headers, 'x-request-id': 'duplicate-hit' } },
    ]);
    await expect(client.searchIssues({ ...params, provider, maxPages: 2 })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      provider,
      status: 200,
      requestId: 'duplicate-hit',
    });
    expect(mock.calls).toHaveLength(2);
  });
  it('accepts all 101 distinct hits at the exact page budget', async () => {
    const { client, mock } = setup([
      numberedPage,
      { body: [{ ...entry, number: '001' }], headers },
    ]);
    const results = await client.searchIssues({ ...params, provider, maxPages: 2 });
    expect(results.map((i) => i.number)).toEqual([...full.map((i) => String(i.number)), '001']);
    expect(mock.calls).toHaveLength(2);
  });
  it.each<[string, MockResponseInit[]]>([
    ['duplicate without totals', [{ body: [entry, { ...entry, number: '1' }] }]],
    [
      'final empty page below an earlier count',
      [numberedPage, { body: [], headers: { total_page: '2' } }],
    ],
    [
      'different counts on successive pages',
      [
        { body: [entry], headers: { total_count: '2', total_page: '2' } },
        { body: [{ ...entry, number: 2 }], headers: { 'x-total-count': '3', total_page: '2' } },
      ],
    ],
    [
      'two conflicting count aliases',
      [{ body: [entry], headers: { total_count: '1', 'x-total-count': '2' } }],
    ],
    [
      'valid alias after malformed count',
      [{ body: [], headers: { total_count: 'invalid', 'x-total-count': '1' } }],
    ],
    ['nonempty result with total zero', [{ body: [entry], headers: { 'x-total-count': '0' } }]],
    [
      'terminal nonempty page below the total',
      [{ body: [entry], headers: { total_page: '1', 'x-total-count': '2' } }],
    ],
  ])('rejects %s', async (_name, pages) => {
    const { client, mock } = setup(pages);
    await expectError(client.searchIssues({ ...params, provider }), {
      code: 'PROVIDER_ERROR',
      provider,
    });
    expect(mock.calls).toHaveLength(pages.length);
  });
  it.each([numberedPage, { body: [entry, entry], headers }])(
    'reports the exhausted page budget before the final count check',
    async (truncated) => {
      const { client, mock } = setup([truncated]);
      await expectError(client.searchIssues({ ...params, provider, maxPages: 1 }), {
        code: 'PAGINATION_LIMIT',
        provider,
      });
      expect(mock.calls).toHaveLength(1);
    },
  );
});

describe('GitHub search proof', () => {
  it('quotes ordinary technical keywords containing colons inside the fixed scope', async () => {
    const { client, mock } = setup([{ body: githubPage([]) }]);
    await expect(client.searchIssues({ ...gh, query: 'std::vector node:fs' })).resolves.toEqual([]);
    expect(mock.calls).toHaveLength(1);
    expect(new URL(mock.calls[0]!.url).searchParams.get('q')).toBe(
      `repo:${REPO.owner}/${REPO.repo} is:issue in:title,body "std::vector" "node:fs"`,
    );
  });
  it.each([
    { owner: 'ok OR' },
    { repo: 'a is:pr' },
    { query: 'term repo:elsewhere/project' },
    { query: '-is:issue' },
    { query: 'is:pr' },
    { query: 'bug -LABEL:docs' },
    { query: 'left OR right' },
    { query: 'NOT bug' },
    { query: 'left AND right' },
    { query: 'bad" quote' },
    { query: 'back\\slash' },
    { query: 'line\nbreak' },
  ])('cannot alter the search expression: %o', async (bad) => {
    const { client, mock } = buildTokenlessClient();
    await expectError(client.searchIssues({ ...gh, ...bad }), {
      code: 'INVALID_ARGUMENT',
      provider: 'github',
    });
    expectNoHttp(mock);
  });
  it.each([
    [{ ...githubPage([entry]), incomplete_results: true }, 'PROVIDER_ERROR'],
    [{ ...githubPage([]), incomplete_results: undefined }, 'PROVIDER_ERROR'],
    [{ ...githubPage([]), items: {} }, 'PROVIDER_ERROR'],
    [githubPage([], 1001), 'PAGINATION_LIMIT'],
    [githubPage([], -1), 'PROVIDER_ERROR'],
    [githubPage([], 0.5), 'PROVIDER_ERROR'],
    [githubPage([{ ...entry, repository: undefined }]), 'PROVIDER_ERROR'],
    [githubPage([entry], 0), 'PROVIDER_ERROR'],
  ] as const)('refuses malformed, incomplete or over-limit envelopes', async (body, code) => {
    const { client, mock } = setup([{ body }]);
    await expectError(client.searchIssues(gh), { code, provider: 'github' });
    expect(mock.calls).toHaveLength(1);
  });
  it.each([
    githubPage([], 2),
    githubPage([{ ...entry, number: '01' }], 2),
    githubPage([{ ...entry, number: 2 }], 3),
    { ...githubPage([{ ...entry, number: 2 }], 2), incomplete_results: true },
  ])('never returns a partial or contradictory second page', async (second) => {
    const { client, mock } = setup([{ body: githubPage([entry], 2) }, { body: second }]);
    await expectError(client.searchIssues(gh), { code: 'PROVIDER_ERROR' });
    expect(mock.calls).toHaveLength(2);
  });
  it('rejects a terminal header inconsistent with the total', async () => {
    const { client, mock } = setup([
      { body: githubPage([entry], 2), headers: { total_page: '1' } },
    ]);
    await expectError(client.searchIssues(gh), { code: 'PROVIDER_ERROR' });
    expect(mock.calls).toHaveLength(1);
  });
  it('accepts exactly 1000 distinct matches at the default page budget, without probing page 11', async () => {
    const responses = Array.from({ length: 10 }, (_, page) => ({
      body: githubPage(
        Array.from({ length: 100 }, (_, i) => ({ ...entry, number: page * 100 + i + 1 })),
        1000,
      ),
    }));
    const { client, mock } = setup(responses);
    const issues = await client.searchIssues(gh);
    expect(issues.map((i) => i.number)).toEqual(
      Array.from({ length: 1000 }, (_, i) => String(i + 1)),
    );
    expect(mock.calls).toHaveLength(10);
  });
});
