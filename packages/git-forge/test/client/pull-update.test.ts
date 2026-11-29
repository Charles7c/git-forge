import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildClient, REPO } from '../helpers/clientHarness.js';
import { jsonResponse } from '../helpers/mockFetch.js';

const atomAck: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/atomgit/pull-update-ack.json', import.meta.url), 'utf8'),
);
const pull = {
  number: 11,
  title: 'edited',
  body: '',
  state: 'closed',
  base: { ref: 'main', sha: 'abc' },
  head: { ref: 'dev', sha: 'def' },
};

describe.each(['github', 'gitee', 'atomgit'] as const)('%s PR update', (provider) => {
  const ref = { provider, ...REPO, number: 11 };
  it('rejects empty patches before dispatch', async () => {
    const { client, mock } = buildClient();
    await expect(client.updatePullRequest(ref)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(mock.calls).toHaveLength(0);
  });

  it('refuses bad PR numbers, titles and states without traffic', async () => {
    const { client, mock } = buildClient();
    for (const patch of [
      { number: 0, title: 'edit' },
      { number: Number.MAX_SAFE_INTEGER + 1, title: 'edit' },
      { title: ' ' },
      { state: 'merged' as 'open' },
    ]) {
      await expect(client.updatePullRequest({ ...ref, ...patch })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        provider,
      });
    }
    expect(mock.calls).toHaveLength(0);
  });

  it('preserves an upstream patch failure without replaying the mutation', async () => {
    const { client, mock } = buildClient({ retry: { maxRetries: 3 } }, [
      {
        match: '/pulls/11',
        responses: [
          jsonResponse(
            { message: 'failed' },
            { status: 503, headers: { 'x-request-id': 'patch-failure' } },
          ),
        ],
      },
    ]);
    await expect(client.updatePullRequest({ ...ref, title: 'new' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      status: 503,
      requestId: 'patch-failure',
    });
    expect(mock.calls.map((c) => c.method)).toEqual(['PATCH']);
  });

  it('patches only requested fields, preserving an explicit empty body', async () => {
    const patch =
      provider === 'atomgit'
        ? { title: 'edited', body: '' }
        : { title: 'edited', body: '', state: 'closed' as const };
    const { client, mock } = buildClient({}, [
      {
        match: '/pulls/11',
        method: 'PATCH',
        responses: [jsonResponse(provider === 'atomgit' ? atomAck : pull)],
      },
      { match: '/pulls/11', method: 'GET', responses: [jsonResponse(pull)] },
    ]);
    expect(await client.updatePullRequest({ ...ref, ...patch })).toMatchObject({
      provider,
      number: 11,
      title: 'edited',
    });
    expect(mock.calls.map((c) => c.method)).toEqual(
      provider === 'atomgit' ? ['PATCH', 'GET'] : ['PATCH'],
    );
    expect(provider === 'gitee' ? mock.calls[0]!.form : mock.calls[0]!.json).toEqual(patch);
  });
});

it('refuses undocumented AtomGit state transitions without sending a partial patch', async () => {
  const { client, mock } = buildClient();
  await expect(
    client.updatePullRequest({
      provider: 'atomgit',
      ...REPO,
      number: 11,
      state: 'open',
      title: 'edited',
    }),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_ON_PROVIDER', capability: 'pulls.update.state' });
  expect(mock.calls).toHaveLength(0);
});
