import { describe, expect, it } from 'vitest';
import { buildClient, EXPECTED_BASE_URLS, REPO } from '../helpers/clientHarness.js';
import { jsonResponse, type MockCall } from '../helpers/mockFetch.js';

const ref = { provider: 'gitee', ...REPO } as const;
const first = { id: 11, name: 'bug' },
  second = { id: 22, name: 'docs' },
  last = { id: 33, name: 'third' };
const list = `${EXPECTED_BASE_URLS.gitee}/repos/${ref.owner}/${ref.repo}/labels`;
const issuePath = `${EXPECTED_BASE_URLS.gitee}/repos/${ref.owner}/issues/17`;
const issue = {
  repository: { full_name: `${ref.owner}/${ref.repo}` },
  number: '17',
  title: 't',
  state: 'closed',
  labels: [last],
};
const foreign = 'https://pagination.invalid/never-follow';
function pages(calls: MockCall[]): number[] {
  return calls.map((c) => {
    const url = new URL(c.url);
    expect([c.method, url.origin + url.pathname]).toEqual(['GET', list]);
    return Number(url.searchParams.get('page'));
  });
}

describe('strict catalog page lower bound', () => {
  it.each<{
    label: string;
    start: Record<string, string>;
    middle?: Record<string, string>;
    empty?: boolean;
  }>([
    { label: 'disappearing total', start: { total_page: '3' } },
    { label: 'empty page and disappearing alias', start: { 'x-total-pages': '3' }, empty: true },
    {
      label: 'shrinking totals',
      start: { total_page: '2', 'x-total-pages': '3' },
      middle: { total_page: '1' },
    },
    {
      label: 'next before last',
      start: { link: `<${foreign}?page=2>; rel="next", <${foreign}?page=3>; rel="last"` },
      middle: { link: `<${foreign}?page=1>; rel="prev"` },
    },
    {
      label: 'next points past a missing ordinal',
      start: { link: `<${foreign}?page=3>; rel="next"` },
    },
    {
      label: 'last conflicts with total',
      start: { link: `<${foreign}?page=3>; rel='last'`, total_page: '1' },
      middle: { total_page: '2' },
    },
  ])('reads every promised page despite $label', async ({ start, middle, empty }) => {
    const { client, mock } = buildClient({}, [
      {
        match: list,
        responses: [
          jsonResponse([first], { headers: start }),
          jsonResponse(empty ? [] : [second], { headers: middle }),
          jsonResponse([last]),
        ],
      },
    ]);
    const labels = await client.listLabels({ ...ref, requireComplete: true, maxPages: 3 });
    expect(pages(mock.calls)).toEqual([1, 2, 3]);
    expect(labels.map((l) => l.name)).toEqual(empty ? ['bug', 'third'] : ['bug', 'docs', 'third']);
  });

  it.each([true, false])(
    'distinguishes partial and complete at the exact budget (strict=%s)',
    async (strict) => {
      const { client, mock } = buildClient({}, [
        {
          match: list,
          responses: [
            jsonResponse([first], { headers: { total_page: '3' } }),
            jsonResponse([second]),
          ],
        },
      ]);
      const result = client.listLabels({ ...ref, maxPages: 2, requireComplete: strict });
      if (strict) await expect(result).rejects.toMatchObject({ code: 'PAGINATION_LIMIT' });
      else expect((await result).map((l) => l.name)).toEqual(['bug', 'docs']);
      expect(pages(mock.calls)).toEqual([1, 2]);
    },
  );

  it('writes the third-page label once, using the original input array', async () => {
    const { client, mock } = buildClient({}, [
      {
        match: list,
        responses: [
          jsonResponse([first], { headers: { total_page: '3' } }),
          jsonResponse([second]),
          jsonResponse([last]),
        ],
      },
      { method: 'PATCH', match: issuePath, responses: [jsonResponse(issue)] },
    ]);
    const labels = ['third'];
    const result = client.updateIssue({ ...ref, number: '17', labels, state: 'closed' });
    labels[0] = 'bug';
    await expect(result).resolves.toMatchObject({ labels: ['third'], state: 'closed' });
    expect(pages(mock.calls.slice(0, -1))).toEqual([1, 2, 3]);
    expect(mock.calls.at(-1)).toMatchObject({
      method: 'PATCH',
      url: issuePath,
      form: { repo: ref.repo, labels: 'third', state: 'closed' },
    });
  });

  it.each(['update', 'ensure'] as const)(
    'does not %s from an incomplete catalog, even if the target was on page one',
    async (action) => {
      for (const exhausted of [false, true]) {
        const { client, mock } = buildClient({}, [
          {
            match: list,
            method: 'GET',
            responses: [
              jsonResponse([first], { headers: { total_page: exhausted ? '101' : '3' } }),
              jsonResponse([]),
              ...(exhausted ? [] : [jsonResponse([], { status: 202 })]),
            ],
          },
        ]);
        const result =
          action === 'update'
            ? client.updateIssue({ ...ref, number: 17, labels: ['bug'] })
            : client.ensureLabel({ ...ref, name: 'absent', color: 'abcdef' });
        await expect(result).rejects.toMatchObject(
          exhausted ? { code: 'PAGINATION_LIMIT' } : { code: 'PROVIDER_ERROR', status: 202 },
        );
        expect(pages(mock.calls)).toEqual(
          Array.from({ length: exhausted ? 100 : 3 }, (_, i) => i + 1),
        );
      }
    },
  );
});

it('does not authorize a sparse PR comment when an exclusion is on the promised third page', async () => {
  const row = { id: 11, body: 'note', created_at: '2026-01-01T00:00:00Z' };
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: '/pulls/comments/11', responses: [jsonResponse(row)] },
    { method: 'GET', match: 'comment_type=pr_comment', responses: [jsonResponse([row])] },
    {
      method: 'GET',
      match: 'comment_type=diff_comment',
      responses: [
        jsonResponse([], { headers: { total_page: '3' } }),
        jsonResponse([]),
        jsonResponse([row]),
      ],
    },
  ]);
  await expect(
    client.deletePullRequestComment({ ...ref, pullNumber: 7, commentId: 11 }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => [c.method, new URL(c.url).searchParams.get('page')])).toEqual([
    ['GET', null],
    ['GET', '1'],
    ['GET', '1'],
    ['GET', '2'],
    ['GET', '3'],
  ]);
});
