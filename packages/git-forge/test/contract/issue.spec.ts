import { describe, expect, expectTypeOf, it } from 'vitest';

import { PROVIDERS, type IssueStatus } from '../../src/index.js';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { expectError, expectNoHttp } from '../helpers/expectError.js';
import { contractRoutes, loadFixtures } from './contractContext.js';

describe('Issue planning status reads', () => {
  const status = { id: 42, name: 'In progress', category: 'started' };
  const custom = { id: 'IS_0042', name: '  Révision  ', category: 'future_category' };

  it.each(['listIssues', 'getIssue'] as const)(
    'preserves planning status in GitHub %s',
    async (method) => {
      const rows = [
        { number: 1, state: 'open', status: { ...status, color: 'blue' } },
        { number: 2, state: 'closed', state_reason: 'completed', status: custom },
        { number: 3, state: 'open', status: null },
        { number: 4, state: 'open' },
        { number: 5, state: 'open', status: { name: 'Backlog' } },
      ];
      const { client } = buildClient({}, [
        { method: 'GET', match: /\/issues\?/, responses: [{ body: rows }] },
        ...rows.map((row) => ({
          method: 'GET',
          match: `/issues/${row.number}`,
          responses: [{ body: row }],
        })),
      ]);
      const ref = { provider: 'github' as const, ...REPO };
      const issues =
        method === 'listIssues'
          ? await client.listIssues({ ...ref, state: 'all' })
          : await Promise.all(rows.map(({ number }) => client.getIssue({ ...ref, number })));
      expect(issues).toHaveLength(5);
      expectTypeOf(issues[0]!.status).toEqualTypeOf<IssueStatus | null | undefined>();
      expect(issues[0]!.status).toStrictEqual(status);
      expect(issues[0]).not.toHaveProperty('native_state');
      expect(issues[1]).toMatchObject({
        state: 'closed',
        state_reason: 'completed',
        status: custom,
      });
      expect(issues[2]).toHaveProperty('status', null);
      expect(issues[3]).not.toHaveProperty('status');
      expect(issues[4]).not.toHaveProperty('status');
    },
  );

  it.each(['gitee', 'atomgit'] as const)(
    'keeps %s native workflow fields without a planning status',
    async (provider) => {
      const state = provider === 'gitee' ? 'progressing' : 'opened';
      const row = { number: '7', state, issue_state: '进行中', status };
      const { client } = buildClient({}, [
        { method: 'GET', match: /\/issues\?/, responses: [{ body: [row] }] },
        { method: 'GET', match: '/issues/7', responses: [{ body: row }] },
      ]);
      const listed = await client.listIssues({ provider, ...REPO, state: 'all' });
      const detail = await client.getIssue({ provider, ...REPO, number: '7' });
      expect(listed).toHaveLength(1);
      for (const issue of [...listed, detail]) {
        expect(issue).toMatchObject({
          state: 'open',
          native_state: state,
          state_label: '进行中',
          issue_state: '进行中',
        });
        expect(issue).not.toHaveProperty('status');
      }
    },
  );
});

/**
 * Issue domain contract.
 *
 * The same assertions run for all three providers: an issue has a string `number`,
 * a numeric alias only when the platform id is decimal, flattened labels, a
 * non-empty `html_url`, and provenance fields. Platform-specific paths and
 * payload quirks are not asserted here.
 */
describe.each(PROVIDERS)('issue contract (%s)', (provider) => {
  const data = loadFixtures(provider);
  const routes = contractRoutes(data);

  it('lists issues as normalized models', async () => {
    const { client } = buildClient({}, routes);
    const issues = await client.listIssues({ provider, ...REPO });

    expect(Array.isArray(issues)).toBe(true);
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(typeof issue.number).toBe('string');
      expect(issue.number.length).toBeGreaterThan(0);
      expect(issue.provider).toBe(provider);
      expect(issue.owner).toBe(REPO.owner);
      expect(issue.repo).toBe(REPO.repo);
      expect(['open', 'closed']).toContain(issue.state);
      expect(typeof issue.title).toBe('string');
      expect(issue.html_url.startsWith('https://')).toBe(true);
      expect(Array.isArray(issue.labels)).toBe(true);
      for (const label of issue.labels) {
        expect(typeof label).toBe('string');
      }
      expect(typeof issue.created_at).toBe('string');
      expect(typeof issue.updated_at).toBe('string');
    }
  });

  it('omits the numeric alias when the platform id is not decimal', async () => {
    const { client } = buildClient({}, routes);
    const issues = await client.listIssues({ provider, ...REPO });

    for (const issue of issues) {
      const parsed = Number(issue.number);
      if (/^\d+$/.test(issue.number) && Number.isSafeInteger(parsed)) {
        expect(issue.number_as_number).toBe(parsed);
      } else {
        // Omitted, not `undefined` and not `NaN`.
        expect('number_as_number' in issue).toBe(false);
      }
    }
  });

  it('deduplicates by the original number, not its numeric alias', async () => {
    const ids = [
      '0007',
      '7',
      '0007',
      'X7',
      '9007199254740991',
      '9007199254740992',
      '1e3',
      '1.5',
      '-1',
    ];
    const { client } = buildClient({}, [
      {
        match: /\/issues\?/,
        responses: [{ body: ids.map((number) => ({ number, state: 'open' })) }],
      },
    ]);
    const issues = await client.listIssues({ provider, ...REPO, state: 'all' });
    expect(issues.map((issue) => issue.number)).toEqual([
      '0007',
      '7',
      'X7',
      '9007199254740991',
      '9007199254740992',
      '1e3',
      '1.5',
      '-1',
    ]);
    expect(issues.map((issue) => issue.number_as_number)).toEqual([
      7,
      7,
      undefined,
      Number.MAX_SAFE_INTEGER,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    for (const issue of issues) {
      expectTypeOf(issue.number).toEqualTypeOf<string>();
      expectTypeOf(issue.number_as_number).toEqualTypeOf<number | undefined>();
      expect(issue).not.toHaveProperty('key');
      if (issue.number_as_number === undefined)
        expect(issue).not.toHaveProperty('number_as_number');
    }
  });

  it('reads one issue by its native id', async () => {
    const { client } = buildClient({}, routes);
    const source = (data.issues as { number?: string | number }[])[0];
    const native = source?.number ?? 1;

    const issue = await client.getIssue({ provider, ...REPO, number: native });
    expect(issue.provider).toBe(provider);
    expect(typeof issue.number).toBe('string');
    expect(issue.html_url.length).toBeGreaterThan(0);
  });

  it('creates an issue and maps the response', async () => {
    const { client } = buildClient({}, routes);
    const issue = await client.createIssue({
      provider,
      ...REPO,
      title: 'contract: create',
      body: 'body',
      labels: ['bug'],
    });
    expect(issue.provider).toBe(provider);
    expect(typeof issue.number).toBe('string');
  });

  it('updates an issue and maps the response', async () => {
    const source = data.issue as { number: string | number };
    const { client } = buildClient({}, [
      {
        method: 'GET',
        match: `/repos/${REPO.owner}/${REPO.repo}/issues/${source.number}`,
        responses: [{ body: source }],
      },
      {
        method: 'PATCH',
        match: '/issues/',
        responses: [{ body: { ...source, title: 'contract: update' } }],
      },
    ]);
    const issue = await client.updateIssue({
      provider,
      ...REPO,
      number: source.number,
      title: 'contract: update',
    });
    expect(issue).toMatchObject({
      provider,
      title: 'contract: update',
      number: String(source.number),
    });
  });

  it('lists issue comments', async () => {
    const { client } = buildClient({}, routes);
    const comments = await client.listIssueComments({ provider, ...REPO, number: 1 });

    expect(comments.length).toBeGreaterThan(0);
    for (const comment of comments) {
      expect(typeof comment.id).toBe('number');
      expect(typeof comment.body).toBe('string');
      expect(comment.provider).toBe(provider);
      // Never an empty string: an absent URL is omitted, not blanked.
      if (comment.html_url !== undefined) {
        expect(comment.html_url.length).toBeGreaterThan(0);
      }
    }
  });

  it('creates an issue comment', async () => {
    const { client } = buildClient({}, routes);
    const comment = await client.createIssueComment({
      provider,
      ...REPO,
      number: 1,
      body: 'contract: comment',
    });
    expect(comment.provider).toBe(provider);
    expect(typeof comment.id).toBe('number');
  });

  it('surfaces a 404 as NOT_FOUND with the provider attached', async () => {
    const { client, mock } = buildClient({}, [
      { match: /.*/, responses: [{ status: 404, body: { message: 'Not Found' } }] },
    ]);
    await expectError(client.getIssue({ provider, ...REPO, number: 999999 }), {
      code: 'NOT_FOUND',
      provider,
      status: 404,
    });
    expect(mock.calls).toHaveLength(1);
  });

  it('surfaces a 401 as AUTH_INVALID', async () => {
    const { client } = buildClient({}, [
      { match: /.*/, responses: [{ status: 401, body: { message: 'Bad credentials' } }] },
    ]);
    await expectError(client.getIssue({ provider, ...REPO, number: 1 }), {
      code: 'AUTH_INVALID',
      provider,
      status: 401,
    });
  });

  it('refuses an empty title before any request', async () => {
    const { client, mock } = buildClient({}, routes);
    await expectError(client.createIssue({ provider, ...REPO, title: '' }), {
      code: 'INVALID_ARGUMENT',
      provider,
    });
    expectNoHttp(mock);
  });
});
