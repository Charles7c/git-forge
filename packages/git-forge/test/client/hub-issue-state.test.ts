import { githubIssueRoute } from '../helpers/githubIssueRoute.js';
import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';
import type { GitClient } from '../../src/client.js';

const raw = (number: string | number, state: string) => ({
  number,
  state,
  title: 'Original title',
  labels: [{ name: 'keep' }],
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-03T00:00:00Z',
  repository: { full_name: `${REPO.owner}/${REPO.repo}` },
});
const github = { ...REPO, provider: 'github' as const, number: 7 };
const gitee = { ...REPO, provider: 'gitee' as const, number: 'I009X' };
const atomgit = { ...REPO, provider: 'atomgit' as const, number: '0007' };
const path = (ownerScoped: boolean, number: string | number) =>
  `/repos/${REPO.owner}${ownerScoped ? '' : '/' + REPO.repo}/issues/${number}`;
const js = (client: GitClient, value: Record<string, unknown>) =>
  client.updateIssue(value as Parameters<GitClient['updateIssue']>[0]);

describe('Hub state-only Issue updates', () => {
  it.each(['completed', 'not_planned'] as const)(
    'sends one GitHub close with reason %s',
    async (reason) => {
      const body = { ...raw(7, 'closed'), state_reason: reason };
      const { client, mock } = buildClient({}, [
        githubIssueRoute(7),
        { match: path(false, 7), method: 'PATCH', responses: [jsonResponse(body)] },
      ]);
      const result = await client.updateIssue({ ...github, state: 'closed', state_reason: reason });
      expect(mock.calls.map((c) => [c.method, c.json])).toEqual([
        ['GET', undefined],
        ['PATCH', { state: 'closed', state_reason: reason }],
      ]);
      expect(result).toMatchObject({
        number: '7',
        state: 'closed',
        state_reason: reason,
        labels: ['keep'],
      });
      expect(result).not.toHaveProperty('native_state');
    },
  );
  it('rejects an unchanged GitHub close reason without reopening or replaying', async () => {
    const { client, mock } = buildClient({}, [
      githubIssueRoute(7, REPO, 'closed'),
      {
        method: 'PATCH',
        match: path(false, 7),
        responses: [jsonResponse({ ...raw(7, 'closed'), state_reason: 'completed' })],
      },
    ]);
    await expect(
      client.updateIssue({ ...github, state: 'closed', state_reason: 'not_planned' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
  });
  it('sends only the GitHub planning status name and returns the platform-derived facts', async () => {
    const status = { id: 27, name: 'Shipped to users', category: 'completed' };
    const { client, mock } = buildClient({}, [
      githubIssueRoute(7),
      {
        match: path(false, 7),
        method: 'PATCH',
        responses: [jsonResponse({ ...raw(7, 'closed'), state_reason: 'completed', status })],
      },
    ]);
    const result = await client.updateIssue({ ...github, status: status.name });
    expect(mock.calls.map((c) => [c.method, c.json])).toEqual([
      ['GET', undefined],
      ['PATCH', { status: 'Shipped to users' }],
    ]);
    expect(result).toMatchObject({ state: 'closed', state_reason: 'completed', status });
    expect(result).not.toHaveProperty('native_state');
  });
  it.each([
    undefined,
    null,
    'In progress',
    { id: 3, category: 'started', name: 'Todo' },
    { id: 3, name: 'In progress' },
    { name: 'In progress', category: 'started' },
  ])('refuses unconfirmed planning status %j without replaying the PATCH', async (status) => {
    const { client, mock } = buildClient({}, [
      githubIssueRoute(7),
      {
        match: path(false, 7),
        method: 'PATCH',
        responses: [jsonResponse({ ...raw(7, 'open'), status })],
      },
    ]);
    await expect(client.updateIssue({ ...github, status: 'In progress' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
  });
  it('submits native Gitee progressing and returns native facts, not a board column', async () => {
    const { client, mock } = buildClient({}, [
      {
        match: path(true, gitee.number),
        method: 'PATCH',
        responses: [
          jsonResponse({
            ...raw(gitee.number, 'progressing'),
            issue_state_detail: { title: '进行中' },
          }),
        ],
      },
    ]);
    expect(await client.updateIssue({ ...gitee, state: 'progressing' })).toMatchObject({
      number: 'I009X',
      state: 'open',
      native_state: 'progressing',
      state_label: '进行中',
    });
    expect(mock.calls.map((c) => [c.method, c.form])).toEqual([
      ['PATCH', { repo: REPO.repo, state: 'progressing' }],
    ]);
  });
  it.each([
    ['open', 'reopen'],
    ['closed', 'close'],
  ] as const)(
    'uses AtomGit %s native id and confirmed current title, preserves labels',
    async (state, wire) => {
      const { client, mock } = buildClient({}, [
        {
          match: path(false, atomgit.number),
          method: 'GET',
          responses: [
            jsonResponse(raw('0007', 'open')),
            jsonResponse({ ...raw('0007', state), issue_state: '待办的' }),
          ],
        },
        { match: path(true, atomgit.number), method: 'PATCH', responses: [{ status: 200 }] },
      ]);
      expect(await client.updateIssue({ ...atomgit, state })).toMatchObject({
        number: '0007',
        state,
        native_state: state,
        state_label: '待办的',
        labels: ['keep'],
      });
      expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'PATCH', 'GET']);
      expect(mock.calls[1]!.json).toEqual({
        repo: REPO.repo,
        title: 'Original title',
        state: wire,
      });
    },
  );
  it.each([
    { ...raw('7', 'open') },
    { ...raw('0007', 'open'), title: ' ' },
    { ...raw('0007', 'open'), title: null },
  ])('never submits a guessed AtomGit title or a title from another issue', async (detail) => {
    const { client, mock } = buildClient({}, [
      { match: '/issues/0007', responses: [jsonResponse(detail)] },
    ]);
    await expect(client.updateIssue({ ...atomgit, state: 'closed' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
    expect(mock.calls.map((c) => c.method)).toEqual(['GET']);
  });
  it.each([
    [{ ...github, state: 'progressing' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...atomgit, state: 'progressing' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...gitee, state: 'closed', state_reason: 'completed' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...atomgit, state: 'closed', state_reason: 'not_planned' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...github, state: 'open', state_reason: 'completed' }, 'INVALID_ARGUMENT'],
    [{ ...github, state_reason: 'completed' }, 'INVALID_ARGUMENT'],
    [{ ...gitee, state: 'rejected' }, 'INVALID_ARGUMENT'],
    [{ ...gitee, status: 'In progress' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...atomgit, status: 'In progress' }, 'UNSUPPORTED_ON_PROVIDER'],
    [{ ...github, status: 'Done', state: 'open' }, 'INVALID_ARGUMENT'],
    [{ ...github, status: 'In review', state_reason: 'completed' }, 'INVALID_ARGUMENT'],
    [{ ...github, status: '   ' }, 'INVALID_ARGUMENT'],
    [{ ...github, status: null }, 'INVALID_ARGUMENT'],
    [{ ...github, status: { category: 'planned' } }, 'INVALID_ARGUMENT'],
  ] as const)('refuses invalid platform state combinations without traffic', async (args, code) => {
    const { client, mock } = buildClient();
    await expect(js(client, args)).rejects.toMatchObject({ code });
    expect(mock.calls).toHaveLength(0);
  });
});
