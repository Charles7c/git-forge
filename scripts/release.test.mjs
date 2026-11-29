import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import {
  checkManifest,
  checkProvenance,
  checkTarget,
  publishArchive,
  release,
} from './release.mjs';

test('npm receives zero fetch retries for the archive publish', () => {
  const calls = [];
  publishArchive('artifacts/sdk.tgz', (command, args) => calls.push([command, ...args]));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['npm', 'publish', 'artifacts/sdk.tgz']);
  assert.deepEqual(
    calls[0].filter((arg) => arg.startsWith('--fetch-retries')),
    ['--fetch-retries=0'],
  );
});

const sdk = '@charles7c/git-forge';
const mcp = `${sdk}-mcp`;
const sha = 'a'.repeat(40);
const env = {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha,
  RELEASE_SHA: sha,
  RELEASE_VERSION: '1.2.3',
  GITHUB_REPOSITORY: 'sample/git-forge',
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '2',
  SDK_SHA512: 'af'.repeat(64),
  MCP_SHA512: 'db'.repeat(64),
};
const archives = [
  { key: 'sdk', name: sdk, file: 'sdk.tgz', hash: env.SDK_SHA512 },
  { key: 'mcp', name: mcp, file: 'mcp.tgz', hash: env.MCP_SHA512 },
];
const slsa = 'https://slsa.dev/provenance/v1';
const publishType = 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1';
const repo = 'https://github.com/sample/git-forge';

function statement(pkg) {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: slsa,
    subject: [
      {
        name: `pkg:npm/%40charles7c/${pkg.name.split('/')[1]}@1.2.3`,
        digest: { sha512: pkg.hash },
      },
    ],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            ref: 'refs/heads/main',
            repository: repo,
            path: '.github/workflows/release.yml',
          },
        },
        resolvedDependencies: [{ uri: `git+${repo}@refs/heads/main`, digest: { gitCommit: sha } }],
      },
      runDetails: { metadata: { invocationId: `${repo}/actions/runs/123/attempts/2` } },
    },
  };
}
function provenance(value) {
  return {
    attestations: [
      { predicateType: publishType },
      {
        predicateType: slsa,
        bundle: {
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            signatures: [{ sig: 'test-only' }],
            payload: Buffer.from(JSON.stringify(value)).toString('base64'),
          },
        },
      },
    ],
  };
}

// In-memory registry: only these four public endpoints exist. No npm process or network.
function registryScenario(change = {}) {
  const writes = [];
  const visible = new Set();
  const reads = [];
  const registry = 'https://registry.npmjs.org';
  const run = () =>
    release(
      archives,
      { ...env, ...change.env },
      {
        pause: () => Promise.resolve(),
        publish(file) {
          writes.push(file);
          assert.notEqual(file, change.rejectWrite, 'write rejected');
          visible.add(file);
        },
        read(url) {
          reads.push(url);
          for (const pkg of archives) {
            const spec = pkg.name.replace('/', '%2f');
            const attestationUrl = `${registry}/-/npm/v1/attestations/${spec}@1.2.3`;
            if (url === `${registry}/${spec}/1.2.3`) {
              if (!visible.has(pkg.file)) return { status: change.preflight?.[pkg.key] ?? 404 };
              const meta = {
                name: pkg.name,
                version: '1.2.3',
                dist: {
                  integrity: `sha512-${Buffer.from(pkg.hash, 'hex').toString('base64')}`,
                  attestations: { url: attestationUrl },
                },
              };
              change.metadata?.(meta, pkg);
              return { status: change.readStatus ?? 200, json: () => meta };
            }
            if (url === attestationUrl && visible.has(pkg.file)) {
              const body = provenance(statement(pkg));
              change.attestations?.(body, pkg);
              return { status: change.attestationStatus ?? 200, json: () => body };
            }
          }
          assert.fail(`unexpected request: ${url}`);
        },
      },
    );
  return { writes, reads, run };
}

test('dispatch must select the exact main commit and a stable version', () => {
  checkTarget(env, sha);
  for (const invalid of [
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REF: 'refs/tags/main' },
    { GITHUB_REF: 'refs/heads/other' },
    { RELEASE_SHA: sha.slice(0, 7) },
    { RELEASE_SHA: 'b'.repeat(40) },
    { RELEASE_VERSION: '01.2.3' },
    { RELEASE_VERSION: '1.2.3-beta.1' },
    { RELEASE_VERSION: '$(false)' },
  ])
    assert.throws(() => checkTarget({ ...env, ...invalid }, sha));
  assert.throws(() => checkTarget(env, 'b'.repeat(40)));
});

test('both packed identities, shared version, SDK range and absence of publish overrides are required', () => {
  for (const name of [sdk, mcp]) {
    const ok = { name, version: '1.2.3', dependencies: name === mcp ? { [sdk]: '^1.2.3' } : {} };
    checkManifest(ok, name, '1.2.3', true);
    for (const invalid of [
      { name: 'other' },
      { version: '1.2.2' },
      { private: true },
      { tag: 'next' },
      { publishConfig: {} },
      { optionalDependencies: { x: 'workspace:*' } },
    ]) {
      assert.throws(() => checkManifest({ ...ok, ...invalid }, name, '1.2.3', true));
    }
    if (name === mcp)
      for (const range of ['workspace:^', '^1.2.2', '*']) {
        assert.throws(() =>
          checkManifest({ ...ok, dependencies: { [sdk]: range } }, name, '1.2.3', true),
        );
      }
  }
});

test('preflight both, write SDK, verify SDK, write MCP, verify MCP', async () => {
  const mock = registryScenario();
  await mock.run();
  assert.deepEqual(mock.writes, ['sdk.tgz', 'mcp.tgz']);
  assert.deepEqual(
    mock.reads.map((url) => new URL(url).pathname),
    [
      '/@charles7c%2fgit-forge/1.2.3',
      '/@charles7c%2fgit-forge-mcp/1.2.3',
      '/@charles7c%2fgit-forge/1.2.3',
      '/-/npm/v1/attestations/@charles7c%2fgit-forge@1.2.3',
      '/@charles7c%2fgit-forge-mcp/1.2.3',
      '/-/npm/v1/attestations/@charles7c%2fgit-forge-mcp@1.2.3',
    ],
  );
});

for (const [label, change, expected] of [
  ['SDK digest changed in transit', { env: { SDK_SHA512: '' } }, []],
  ['MCP digest changed in transit', { env: { MCP_SHA512: env.SDK_SHA512 } }, []],
  ['partial SDK exists', { preflight: { sdk: 200 } }, []],
  ['partial MCP exists', { preflight: { mcp: 200 } }, []],
  ['ambiguous preflight', { preflight: { mcp: 503 } }, []],
  ['SDK publish failed', { rejectWrite: 'sdk.tgz' }, ['sdk.tgz']],
  ['MCP publish failed', { rejectWrite: 'mcp.tgz' }, ['sdk.tgz', 'mcp.tgz']],
  ['metadata missing', { readStatus: 404 }, ['sdk.tgz']],
  [
    'wrong registry package',
    {
      metadata: (m) => {
        m.name = mcp;
      },
    },
    ['sdk.tgz'],
  ],
  [
    'wrong registry version',
    {
      metadata: (m) => {
        m.version = '1.2.2';
      },
    },
    ['sdk.tgz'],
  ],
  [
    'wrong registry digest',
    {
      metadata: (m) => {
        m.dist.integrity = 'sha512-bad';
      },
    },
    ['sdk.tgz'],
  ],
  [
    'foreign attestation URL',
    {
      metadata: (m) => {
        m.dist.attestations.url = 'https://other.invalid';
      },
    },
    ['sdk.tgz'],
  ],
  [
    'missing attestations',
    {
      metadata: (m) => {
        m.dist.attestations = undefined;
      },
    },
    ['sdk.tgz'],
  ],
  ['attestation not readable', { attestationStatus: 503 }, ['sdk.tgz']],
  [
    'publish attestation only',
    {
      attestations: (b) => {
        b.attestations = b.attestations.slice(0, 1);
      },
    },
    ['sdk.tgz'],
  ],
  [
    'MCP verification failed after both writes',
    {
      attestations: (b, p) => {
        if (p.key === 'mcp') b.attestations = [];
      },
    },
    ['sdk.tgz', 'mcp.tgz'],
  ],
]) {
  test(`fail closed: ${label}`, async () => {
    const mock = registryScenario(change);
    await assert.rejects(mock.run());
    assert.deepEqual(mock.writes, expected);
  });
}

test('a registry marker is not evidence: require the matching SLSA statement and source', () => {
  const pkg = archives[0];
  for (const mutate of [
    (s) => {
      s._type = 'unrecognized';
    },
    (s) => {
      s.predicateType = publishType;
    },
    (s) => {
      s.subject[0].name = `pkg:npm/${mcp}@1.2.3`;
    },
    (s) => {
      s.subject[0].digest.sha512 = env.MCP_SHA512;
    },
    (s) => {
      s.predicate.buildDefinition.externalParameters.workflow.repository += '-fork';
    },
    (s) => {
      s.predicate.buildDefinition.externalParameters.workflow.ref = 'refs/heads/other';
    },
    (s) => {
      s.predicate.buildDefinition.externalParameters.workflow.path = '.github/workflows/ci.yml';
    },
    (s) => {
      s.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = 'b'.repeat(40);
    },
    (s) => {
      s.predicate.buildDefinition.resolvedDependencies[0].uri += '-fork';
    },
    (s) => {
      s.predicate.runDetails.metadata.invocationId += '0';
    },
  ]) {
    const s = statement(pkg);
    mutate(s);
    assert.throws(() => checkProvenance(provenance(s), pkg, env));
  }
});
