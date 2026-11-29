import { expect, it } from 'vitest';
import { buildClient } from '../helpers/clientHarness.js';
import { jsonResponse, type MockCall } from '../helpers/mockFetch.js';

const ref = { provider: 'atomgit', owner: 'qa', repo: 'alpha' } as const;
const list = { ...ref, number: 7 };
const key = { ...ref, pullNumber: 7, commentId: 12 };
const detail = '/pulls/comments/12';
const ordinary = 'comment_type=pr_comment';
const review = 'comment_type=diff_comment';
const row = (id: number) => ({ id, body: `body ${id}`, created_at: '2026-01-01T00:00:00Z' });
const typed = (id: number) => ({ ...row(id), comment_type: 'pr_comment' });
function trace(calls: MockCall[]) {
  return calls.map((c) => {
    const url = new URL(c.url);
    expect(url.origin).toBe('https://api.atomgit.com');
    const filter = url.searchParams.get('comment_type');
    if (filter) expect(url.pathname).toBe('/api/v5/repos/qa/alpha/pulls/7/comments');
    else expect(url.pathname).toBe(`/api/v5/repos/qa/alpha${detail}`);
    return filter ? [filter, url.searchParams.get('page')] : [c.method, c.json];
  });
}

it('flattens ordinary replies in tree/page order and deduplicates roots without hiding later descendants', async () => {
  const { client, mock } = buildClient({}, [
    {
      match: ordinary,
      responses: [
        jsonResponse([{ ...typed(11), reply: [{ ...typed(12), reply: [typed(13)] }, typed(14)] }], {
          headers: { total_page: '3' },
        }),
        jsonResponse([]),
        jsonResponse([{ ...typed(12), reply: [typed(13), typed(15)] }, typed(16)]),
      ],
    },
  ]);
  expect((await client.listPullRequestComments(list)).map((c) => [c.id, c.body])).toEqual(
    [11, 12, 13, 14, 15, 16].map((id) => [id, `body ${id}`]),
  );
  expect(trace(mock.calls)).toEqual([
    ['pr_comment', '1'],
    ['pr_comment', '2'],
    ['pr_comment', '3'],
  ]);
});

it.each<Record<string, string>>([{ total_page: '3' }, { link: '<?page=3>; rel="last"' }])(
  'visits a promised page before any reply has been seen (%o)',
  async (headers) => {
    const responses = [
      jsonResponse([typed(10)], { headers }),
      jsonResponse([]),
      jsonResponse([{ ...typed(11), reply: [typed(12)] }, typed(12)]),
    ];
    const { client, mock } = buildClient({}, [
      { match: ordinary, responses: [...responses, ...responses] },
      { method: 'GET', match: detail, responses: [jsonResponse(row(12))] },
    ]);
    const comments = await client.listPullRequestComments({ ...list, maxPages: 3 });
    expect(comments.map((c) => c.id)).toEqual([10, 11, 12]);
    await expect(client.getPullRequestComment(key)).resolves.toMatchObject({ id: 12 });
    const pages = [
      ['pr_comment', '1'],
      ['pr_comment', '2'],
      ['pr_comment', '3'],
    ];
    expect(trace(mock.calls)).toEqual([...pages, ['GET', undefined], ...pages]);
  },
);

it.each([
  ['atomgit', 2],
  ['gitee', 3],
] as const)(
  'preserves display truncation and legacy paging for %s with budget %i',
  async (provider, maxPages) => {
    const { client, mock } = buildClient({}, [
      {
        match: ordinary,
        responses: [
          jsonResponse([typed(10)], { headers: { total_page: '3' } }),
          jsonResponse([]),
          jsonResponse([typed(11)]),
        ],
      },
    ]);
    expect(
      (await client.listPullRequestComments({ ...list, provider, maxPages })).map((c) => c.id),
    ).toEqual([10]);
    expect(mock.calls.map((c) => [c.method, new URL(c.url).searchParams.get('page')])).toEqual([
      ['GET', '1'],
      ['GET', '2'],
    ]);
  },
);

it('does not authorize a delete on a budget-truncated flat membership proof', async () => {
  const { client, mock } = buildClient({}, [
    { method: 'GET', match: detail, responses: [jsonResponse(row(12))] },
    {
      match: ordinary,
      responses: [jsonResponse([typed(12)], { headers: { total_page: '101' } }), jsonResponse([])],
    },
  ]);
  await expect(client.deletePullRequestComment(key)).rejects.toMatchObject({
    code: 'PAGINATION_LIMIT',
  });
  expect(trace(mock.calls)).toEqual([
    ['GET', undefined],
    ...Array.from({ length: 100 }, (_, i) => ['pr_comment', String(i + 1)]),
  ]);
});

it('counts paginated roots, not replies, for the page-size probe', async () => {
  const { client, mock } = buildClient({}, [
    {
      match: ordinary,
      responses: [
        jsonResponse([
          { ...typed(11), reply: Array.from({ length: 100 }, (_, i) => typed(i + 12)) },
        ]),
      ],
    },
  ]);
  expect((await client.listPullRequestComments({ ...list, maxPages: 1 })).map((c) => c.id)).toEqual(
    Array.from({ length: 101 }, (_, i) => i + 11),
  );
  expect(trace(mock.calls)).toEqual([['pr_comment', '1']]);
});

it('requires both complete, disjoint views for a sparse ordinary reply tree', async () => {
  const { client, mock } = buildClient({}, [
    { match: ordinary, responses: [jsonResponse([{ ...row(11), reply: [row(12)] }])] },
    {
      match: review,
      responses: [
        jsonResponse([], { headers: { total_page: '3' } }),
        jsonResponse([]),
        jsonResponse([{ ...row(30), reply: [row(31)] }]),
      ],
    },
  ]);
  expect((await client.listPullRequestComments(list)).map((c) => c.id)).toEqual([11, 12]);
  expect(trace(mock.calls)).toEqual([
    ['pr_comment', '1'],
    ['diff_comment', '1'],
    ['diff_comment', '2'],
    ['diff_comment', '3'],
  ]);
});

it.each(['get', 'update', 'delete'] as const)(
  'proves a sparse reply for %s on the fixed comment endpoint',
  async (op) => {
    const { client, mock } = buildClient({}, [
      { match: detail, method: 'GET', responses: [jsonResponse(row(12))] },
      { match: ordinary, responses: [jsonResponse([{ ...typed(11), reply: [typed(12)] }])] },
      { match: detail, method: 'PATCH', responses: [jsonResponse({ ...row(12), body: 'edit' })] },
      { match: detail, method: 'DELETE', responses: [{ status: 204 }] },
    ]);
    const result = client[`${op}PullRequestComment`]({ ...key, body: 'edit' });
    if (op === 'delete') await expect(result).resolves.toBeUndefined();
    else
      await expect(result).resolves.toMatchObject({
        id: 12,
        body: op === 'get' ? 'body 12' : 'edit',
      });
    expect(trace(mock.calls)).toEqual([
      ['GET', undefined],
      ['pr_comment', '1'],
      ...(op === 'update'
        ? [
            ['PATCH', { body: 'edit' }],
            ['pr_comment', '1'],
          ]
        : op === 'delete'
          ? [['DELETE', undefined]]
          : []),
    ]);
  },
);

it.each([
  { comment_type: 'diff_comment' },
  { comment_type: 'pr_comment', position: { new_line: 2 } },
])(
  'excludes a review node and all its descendants even across flattened duplicates (%o)',
  async (marker) => {
    const { client } = buildClient({}, [
      {
        match: ordinary,
        responses: [
          jsonResponse(
            [{ ...typed(11), reply: [typed(12), { ...row(20), ...marker, reply: [typed(21)] }] }],
            { headers: { total_page: '2' } },
          ),
          jsonResponse([{ ...typed(21), reply: [typed(22)] }, typed(22)]),
        ],
      },
    ]);
    expect((await client.listPullRequestComments(list)).map((c) => c.id)).toEqual([11, 12]);
  },
);

it.each([ordinary, review])(
  'a truncated %s view is not proof of an ordinary reply',
  async (truncated) => {
    const { client } = buildClient({}, [
      {
        match: ordinary,
        responses: [
          jsonResponse([{ ...row(11), reply: [row(12)] }], {
            headers: { total_page: truncated === ordinary ? '2' : '1' },
          }),
        ],
      },
      {
        match: review,
        responses: [
          jsonResponse([], { headers: { total_page: truncated === review ? '2' : '1' } }),
        ],
      },
    ]);
    await expect(client.listPullRequestComments({ ...list, maxPages: 1 })).rejects.toMatchObject({
      code: 'PAGINATION_LIMIT',
    });
  },
);

it.each([
  {
    label: 'overlap on the final review page',
    candidate: row(12),
    conflict: { ...row(99), reply: [row(12)] },
  },
  {
    label: 'wrong parent on a child',
    candidate: {
      ...row(12),
      pull_request_url: 'https://api.atomgit.com/api/v5/repos/qa/alpha/pulls/8',
    },
    conflict: undefined,
  },
  { label: 'malformed reply', candidate: { ...row(12), reply: {} }, conflict: undefined },
])('rejects $label before any write', async ({ candidate, conflict }) => {
  const { client, mock } = buildClient({}, [
    { match: detail, responses: [jsonResponse(row(12))] },
    { match: ordinary, responses: [jsonResponse([{ ...row(11), reply: [candidate] }])] },
    {
      match: review,
      responses: [
        jsonResponse([], { headers: { 'x-total-pages': '3' } }),
        jsonResponse([]),
        jsonResponse([conflict]),
      ],
    },
  ]);
  await expect(client.deletePullRequestComment(key)).rejects.toMatchObject({
    code: 'PROVIDER_ERROR',
  });
  expect(trace(mock.calls)).toEqual([
    ['GET', undefined],
    ['pr_comment', '1'],
    ...(conflict
      ? [
          ['diff_comment', '1'],
          ['diff_comment', '2'],
          ['diff_comment', '3'],
        ]
      : []),
  ]);
});

it.each([
  [
    { ...typed(11), reply: [typed(12)] },
    { ...typed(13), reply: [typed(12)] },
  ],
  [
    { ...typed(11), reply: [typed(12)] },
    { ...typed(12), reply: [typed(11)] },
  ],
])('refuses contradictory parent chains before writing', async (first, second) => {
  const { client, mock } = buildClient({}, [
    { match: detail, responses: [jsonResponse(row(12))] },
    {
      match: ordinary,
      responses: [jsonResponse([first], { headers: { total_page: '2' } }), jsonResponse([second])],
    },
  ]);
  await expect(client.updatePullRequestComment({ ...key, body: 'edit' })).rejects.toMatchObject({
    code: 'PROVIDER_ERROR',
  });
  expect(trace(mock.calls)).toEqual([
    ['GET', undefined],
    ['pr_comment', '1'],
    ['pr_comment', '2'],
  ]);
});

it.each([true, false])(
  'requires all promised pages only once tree proof is needed (nested=%s)',
  async (nested) => {
    const { client, mock } = buildClient({}, [
      {
        match: ordinary,
        responses: [
          jsonResponse([typed(10)], { headers: { total_page: '3' } }),
          jsonResponse([nested ? { ...typed(11), reply: [typed(12)] } : typed(11)]),
        ],
      },
    ]);
    const result = client.listPullRequestComments({ ...list, maxPages: 2 });
    if (nested) await expect(result).rejects.toMatchObject({ code: 'PAGINATION_LIMIT' });
    else expect((await result).map((c) => c.id)).toEqual([10, 11]);
    expect(trace(mock.calls)).toEqual([
      ['pr_comment', '1'],
      ['pr_comment', '2'],
    ]);
  },
);

it('does not import AtomGit nested membership into Gitee', async () => {
  const { client, mock } = buildClient({}, [
    { match: detail, responses: [jsonResponse(row(12))] },
    { match: ordinary, responses: [jsonResponse([{ ...typed(11), reply: [typed(12)] }])] },
  ]);
  expect(
    (await client.listPullRequestComments({ ...list, provider: 'gitee' })).map((c) => c.id),
  ).toEqual([11]);
  await expect(
    client.deletePullRequestComment({ ...key, provider: 'gitee' }),
  ).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  expect(mock.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET']);
});
