import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const providers = ['github', 'gitee', 'atomgit'] as const;

describe.each(providers)('%s resource lifecycle', (provider) => {
  const ref = { provider, ...REPO };

  it('rejects an empty label patch before making a request', async () => {
    const { client, mock } = buildClient();
    await expect(client.updateLabel({ ...ref, name: 'bug' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    expect(mock.calls).toHaveLength(0);
  });

  it('reads a task label with a reserved character in its name', async () => {
    const label = { name: 'a/b?', color: 'ff00aa' };
    const { client, mock } = buildClient({}, [
      { match: '/labels', responses: [jsonResponse(provider === 'atomgit' ? [label] : label)] },
    ]);
    expect(await client.getLabel({ ...ref, name: label.name })).toMatchObject({
      ...label,
      color: '#ff00aa',
    });
    expect(
      new URL(mock.calls[0]!.url).pathname.endsWith(
        provider === 'atomgit' ? '/labels' : '/labels/a%2Fb%3F',
      ),
    ).toBe(true);
  });
  it('sends a scoped patch and removes the named task label', async () => {
    const label = { name: 'triage', color: 'aabbcc' };
    const { client, mock } = buildClient({}, [
      {
        match: '/labels/bug%2Ffix',
        responses: [
          jsonResponse(label),
          provider === 'atomgit' ? jsonResponse({}) : { status: 204 },
        ],
      },
    ]);
    const key = { ...ref, name: 'bug/fix' };
    expect(await client.updateLabel({ ...key, newName: 'triage', color: '#abc' })).toMatchObject({
      name: 'triage',
      color: '#aabbcc',
    });
    const patch = mock.calls[0]!;
    expect(patch.method).toBe('PATCH');
    if (provider === 'atomgit') {
      expect(Object.fromEntries(new URL(patch.url).searchParams)).toEqual({
        name: 'triage',
        color: '#aabbcc',
      });
      expect(patch.body).toBeUndefined();
    } else if (provider === 'gitee')
      expect(patch.form).toEqual({ name: 'triage', color: 'aabbcc' });
    else expect(patch.json).toEqual({ new_name: 'triage', color: 'aabbcc' });
    await expect(client.deleteLabel(key)).resolves.toBeUndefined();
    expect(mock.calls.map((c) => c.method)).toEqual(['PATCH', 'DELETE']);
  });

  it('rejects traversal, malformed names and invalid patch fields even with readonly enabled', async () => {
    const { client, mock } = buildClient({ readonly: true });
    for (const name of [
      '..',
      '../a',
      'a/../b',
      '%2e%2e',
      '%252f',
      'bad' + String.fromCharCode(10),
      'bad' + String.fromCharCode(0xd800),
    ]) {
      await expect(client.deleteLabel({ ...ref, name })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        provider,
      });
    }
    await expect(client.updateLabel({ ...ref, name: 'ok', color: 'orange' })).rejects.toMatchObject(
      { code: 'INVALID_ARGUMENT' },
    );
    expect(mock.calls).toHaveLength(0);
  });

  it('reads back the renamed resource after a 204 update and accepts an empty 200 delete', async () => {
    const label = { name: 'v2', color: '00ff00' };
    const { client, mock } = buildClient({}, [
      { match: '/labels/v1', method: 'PATCH', responses: [{ status: 204 }] },
      {
        match: '/labels',
        method: 'GET',
        responses: [jsonResponse(provider === 'atomgit' ? [label] : label)],
      },
      { match: '/labels/v2', method: 'DELETE', responses: [{ status: 200 }] },
    ]);
    expect(await client.updateLabel({ ...ref, name: 'v1', newName: 'v2' })).toMatchObject({
      name: 'v2',
      color: '#00ff00',
    });
    await expect(client.deleteLabel({ ...ref, name: 'v2' })).resolves.toBeUndefined();
    expect(mock.calls.map((c) => c.method)).toEqual(['PATCH', 'GET', 'DELETE']);
  });

  it('does not report accepted-but-pending deletion as completed', async () => {
    const { client, mock } = buildClient({}, [
      { match: '/labels/bug', responses: [jsonResponse({ pending: true }, { status: 202 })] },
    ]);
    await expect(client.deleteLabel({ ...ref, name: 'bug' })).rejects.toMatchObject({
      provider,
      code: 'PROVIDER_ERROR',
      status: 202,
    });
    expect(mock.calls).toHaveLength(1);
  });

  it('never interprets a malformed label response as absence', async () => {
    const { client } = buildClient({}, [{ match: '/labels', responses: [jsonResponse({})] }]);
    await expect(client.getLabel({ ...ref, name: 'bug' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
  });
});

it('AtomGit reports NOT_FOUND only after a valid complete catalog', async () => {
  const ref = { provider: 'atomgit' as const, ...REPO, name: 'wanted' };
  const { client, mock } = buildClient({}, [
    {
      match: '/labels?',
      responses: [
        jsonResponse([{ name: 'other' }], { headers: { total_page: '2' } }),
        jsonResponse([]),
      ],
    },
  ]);
  await expect(client.getLabel(ref)).rejects.toMatchObject({
    code: 'NOT_FOUND',
    provider: 'atomgit',
  });
  expect(mock.calls.map((c) => new URL(c.url).searchParams.get('page'))).toEqual(['1', '2']);
  mock.setRoutes([
    {
      match: '/labels?',
      responses: [jsonResponse([{ name: 'other' }], { headers: { total_page: '101' } })],
    },
  ]);
  await expect(client.getLabel(ref)).rejects.toMatchObject({ code: 'PAGINATION_LIMIT' });
  expect(mock.calls.at(-1)?.method).toBe('GET');
  mock.setRoutes([{ match: '/labels?', responses: [jsonResponse([{ name: 'wanted' }, {}])] }]);
  await expect(client.getLabel(ref)).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
});

it.each(['gitee', 'atomgit'] as const)(
  '%s rejects the entire unsupported label description patch',
  async (provider) => {
    const { client, mock } = buildClient();
    await expect(
      client.updateLabel({ provider, ...REPO, name: 'old', newName: 'new', description: '' }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_ON_PROVIDER',
      capability: 'labels.update.description',
    });
    expect(mock.calls).toHaveLength(0);
  },
);
