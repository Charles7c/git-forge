import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import * as api from './release.mjs';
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

function statement(pkg, source = env) {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: slsa,
    subject: [
      {
        name: `pkg:npm/%40charles7c/${pkg.name.split('/')[1]}@${source.RELEASE_VERSION}`,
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
        resolvedDependencies: [
          { uri: `git+${repo}@refs/heads/main`, digest: { gitCommit: source.RELEASE_SHA } },
        ],
      },
      runDetails: {
        metadata: {
          invocationId: `${repo}/actions/runs/${source.GITHUB_RUN_ID}/attempts/${source.GITHUB_RUN_ATTEMPT}`,
        },
      },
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

const frozen = {
  SDK_SHA512:
    '7b2202f1c350f40b4531e4b4d141d92213510a2f517d41ff4a25b1088615d01b70f51ea8adc7377bf802542d8f3a11954c6eb43c952733f06c4131255cbbe373',
  MCP_SHA512:
    'cae03cb0f31475fd7df4e54d65767ada7808e6c36e960215e0e375f962c05d101256ada335198795e92036bbdaa92145ddf4c817ada7db916a21f287f5105e7a',
};
const previous = {
  RELEASE_VERSION: '0.4.0',
  RELEASE_SHA: '431b09a90bf33188d51a39f2cff9c054db1315a6',
  GITHUB_RUN_ID: '46262494517',
  GITHUB_RUN_ATTEMPT: '1',
};
const registry = 'https://registry.npmjs.org';
const sdkTarball = `${registry}/${sdk}/-/git-forge-0.4.0.tgz`;

// In-memory registry and clock. A recovery starts with only the historical SDK visible.
function registryScenario(change = {}) {
  const current = {
    ...env,
    ...(change.recovery && { ...frozen, RELEASE_VERSION: '0.4.0', RECOVER_MCP_040: 'true' }),
    ...change.env,
  };
  const version = current.RELEASE_VERSION;
  const packed = archives.map((pkg) => ({
    ...pkg,
    hash:
      change.hash?.[pkg.key] ?? (change.recovery ? frozen : env)[`${pkg.key.toUpperCase()}_SHA512`],
  }));
  const writes = [];
  const visible = new Set(change.recovery ? ['sdk.tgz'] : []);
  const reads = [];
  const pauses = [];
  let time = 0;
  const io = {
    now: () => time,
    pause(ms) {
      pauses.push(ms);
      time += ms;
    },
    publish(file) {
      writes.push(file);
      assert.notEqual(file, change.rejectWrite, 'write rejected');
      visible.add(file);
    },
    readTarballHash(url) {
      reads.push(url);
      assert.equal(url, sdkTarball);
      return change.tarballHash ?? frozen.SDK_SHA512;
    },
    read(url) {
      reads.push(url);
      for (const pkg of packed) {
        const spec = pkg.name.replace('/', '%2f');
        const attestationUrl = `${registry}/-/npm/v1/attestations/${spec}@${version}`;
        if (url === `${registry}/${spec}/${version}`) {
          if (!visible.has(pkg.file)) return { status: change.preflight?.[pkg.key] ?? 404 };
          const meta = {
            name: pkg.name,
            version,
            dist: {
              integrity: `sha512-${Buffer.from(pkg.hash, 'hex').toString('base64')}`,
              attestations: { url: attestationUrl },
              tarball: pkg.key === 'sdk' ? sdkTarball : undefined,
            },
          };
          change.metadata?.(meta, pkg, time);
          return { status: change.readStatus ?? 200, json: () => meta };
        }
        if (url === attestationUrl && visible.has(pkg.file)) {
          const source = change.recovery && pkg.key === 'sdk' ? previous : current;
          const body = provenance(statement(pkg, change.source?.[pkg.key] ?? source));
          change.attestations?.(body, pkg);
          return { status: change.attestationStatus ?? 200, json: () => body };
        }
      }
      assert.fail(`unexpected request: ${url}`);
    },
  };
  return {
    writes,
    reads,
    pauses,
    run: () => release(packed, current, io),
    rehearse: () => api.preflight(packed, current, io),
  };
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

for (const recovery of [false, true]) {
  test(`late provenance settles after 45s without repeating a write (recovery=${recovery})`, async () => {
    const mock = registryScenario({
      recovery,
      metadata(meta, pkg, time) {
        if (pkg.key === 'mcp' && time < 45_000) delete meta.dist.attestations;
      },
    });
    await mock.run();
    assert.deepEqual(mock.pauses, [15000, 15000, 15000]);
    assert.deepEqual(mock.writes, recovery ? ['mcp.tgz'] : ['sdk.tgz', 'mcp.tgz']);
  });
}

test('permanently unavailable GET exhausts its ten-minute budget; no second write', async () => {
  const mock = registryScenario({ readStatus: 404 });
  await assert.rejects(mock.run(), /HTTP 404/u);
  assert.equal(
    mock.pauses.reduce((a, b) => a + b, 0),
    600_000,
  );
  assert.deepEqual(mock.writes, ['sdk.tgz']);
});

test('network timeout on a post-write GET can settle without a second publish', async () => {
  const mock = registryScenario({
    metadata(meta, pkg, time) {
      if (!time) throw new globalThis.DOMException('GET timed out', 'TimeoutError');
    },
  });
  await mock.run();
  assert.deepEqual(mock.pauses, [15000]);
  assert.deepEqual(mock.writes, ['sdk.tgz', 'mcp.tgz']);
});

for (const [label, change] of [
  [
    'digest',
    {
      metadata: (meta) => {
        meta.dist.integrity = 'incorrect';
      },
    },
  ],
  [
    'identity',
    {
      metadata: (meta) => {
        meta.name = mcp;
      },
    },
  ],
  [
    'publish-only',
    {
      attestations: (body) => {
        body.attestations = [{ predicateType: publishType }];
      },
    },
  ],
  ['HTTP 403', { readStatus: 403 }],
]) {
  test(`definitive post-write mismatch does not poll: ${label}`, async () => {
    const mock = registryScenario(change);
    await assert.rejects(mock.run());
    assert.deepEqual(mock.pauses, []);
    assert.deepEqual(mock.writes, ['sdk.tgz']);
  });
}

test('0.4.0 recovery preflight proves the old SDK, reads its tarball and requires absent MCP without writing', async () => {
  const mock = registryScenario({ recovery: true });
  const targets = await mock.rehearse();
  assert.deepEqual(
    targets.map((pkg) => pkg.name),
    [mcp],
  );
  assert.deepEqual(mock.writes, []);
  assert.deepEqual(mock.reads, [
    `${registry}/@charles7c%2fgit-forge/0.4.0`,
    `${registry}/-/npm/v1/attestations/@charles7c%2fgit-forge@0.4.0`,
    sdkTarball,
    `${registry}/@charles7c%2fgit-forge-mcp/0.4.0`,
  ]);
});

for (const [label, change, reason] of [
  ['other version', { env: { RELEASE_VERSION: '0.4.1' } }, /0\.4\.0/u],
  [
    'SDK repack with matching CI hash',
    { env: { SDK_SHA512: env.SDK_SHA512 }, hash: { sdk: env.SDK_SHA512 } },
    /frozen/u,
  ],
  [
    'MCP repack with matching CI hash',
    { env: { MCP_SHA512: env.MCP_SHA512 }, hash: { mcp: env.MCP_SHA512 } },
    /frozen/u,
  ],
  ['other public SDK bytes', { tarballHash: env.SDK_SHA512 }, /tarball/u],
  [
    'foreign public tarball endpoint',
    {
      metadata: (meta) => {
        meta.dist.tarball = 'https://other.invalid/archive.tgz';
      },
    },
    /tarball/u,
  ],
  [
    'wrong SDK integrity',
    {
      metadata: (meta) => {
        meta.dist.integrity = 'incorrect';
      },
    },
    /integrity/u,
  ],
  ['new commit on SDK proof', { source: { sdk: { ...previous, RELEASE_SHA: sha } } }, /commit/u],
  [
    'new invocation on SDK proof',
    { source: { sdk: { ...previous, GITHUB_RUN_ID: '123' } } },
    /invocation|actions\/runs/u,
  ],
  [
    'wrong attempt on SDK proof',
    { source: { sdk: { ...previous, GITHUB_RUN_ATTEMPT: '2' } } },
    /invocation|attempts/u,
  ],
  ['MCP already exists', { preflight: { mcp: 200 } }, /HTTP 200/u],
  ['MCP read is inconclusive', { preflight: { mcp: 503 } }, /HTTP 503/u],
]) {
  test(`recovery refuses before any write: ${label}`, async () => {
    const mock = registryScenario({ recovery: true, ...change });
    await assert.rejects(mock.run(), reason);
    assert.deepEqual(mock.writes, []);
    assert.deepEqual(mock.pauses, []);
  });
}

test('a recovery MCP attestation from the historical run is rejected after exactly one MCP write', async () => {
  const mock = registryScenario({ recovery: true, source: { mcp: previous } });
  await assert.rejects(mock.run(), /commit/u);
  assert.deepEqual(mock.writes, ['mcp.tgz']);
  assert.deepEqual(mock.pauses, []);
});

test('public tarball SHA-512 is computed from the response bytes', async () => {
  const hash = await api.readTarballHash(sdkTarball, () => new globalThis.Response('abc'));
  assert.equal(
    hash,
    'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
  );
  await assert.rejects(
    api.readTarballHash(sdkTarball, () => new globalThis.Response(null, { status: 404 })),
    /HTTP 404/u,
  );
});
