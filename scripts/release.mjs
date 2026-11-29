import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const registry = 'https://registry.npmjs.org';
const slsa = 'https://slsa.dev/provenance/v1';
const workflowFile = '.github/workflows/release.yml';
const sdk = '@charles7c/git-forge';
const packages = [
  { key: 'sdk', name: sdk },
  { key: 'mcp', name: `${sdk}-mcp` },
];
// Reviewed evidence for the one partial release. None of these are dispatch inputs.
const original040 = {
  RELEASE_VERSION: '0.4.0',
  GITHUB_REF: 'refs/heads/main',
  RELEASE_SHA: '431b09a90bf33188d51a39f2cff9c054db1315a6',
  GITHUB_RUN_ID: '46262494517',
  GITHUB_RUN_ATTEMPT: '1',
};
const frozen040 = {
  sdk: '7b2202f1c350f40b4531e4b4d141d92213510a2f517d41ff4a25b1088615d01b70f51ea8adc7377bf802542d8f3a11954c6eb43c952733f06c4131255cbbe373',
  mcp: 'cae03cb0f31475fd7df4e54d65767ada7808e6c36e960215e0e375f962c05d101256ada335198795e92036bbdaa92145ddf4c817ada7db916a21f287f5105e7a',
};
const sdkTarball040 = `${registry}/${sdk}/-/git-forge-0.4.0.tgz`;
const readWindowMs = 10 * 60_000;
const readIntervalMs = 15_000;

/** The checked-out commit, dispatch ref and human confirmation must agree. */
export function checkTarget(env, head) {
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'manual dispatch required');
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'select main');
  assert.match(env.RELEASE_SHA, /^[0-9a-f]{40}$/u, 'enter a full lowercase SHA');
  assert.equal(env.RELEASE_SHA, env.GITHUB_SHA, 'SHA differs from dispatch');
  assert.equal(head, env.RELEASE_SHA, 'SHA differs from checkout');
  assert.match(
    env.RELEASE_VERSION,
    /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u,
    'stable X.Y.Z required',
  );
}

/** Check what pnpm actually packed, not just its source package.json. */
export function checkManifest(manifest, name, version, packed = false) {
  assert.equal(manifest.name, name, 'package name mismatch');
  assert.equal(manifest.version, version, `${name}: version mismatch`);
  assert.ok(!manifest.private, `${name}: private package`);
  if (packed) {
    // npm interprets publishConfig and tag as publish-time options, even for tarballs.
    assert.ok(!('publishConfig' in manifest || 'tag' in manifest), `${name}: publish overrides`);
    if (name !== sdk) assert.equal(manifest.dependencies?.[sdk], `^${version}`, 'packed SDK range');
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      for (const spec of Object.values(manifest[field] ?? {})) {
        assert.doesNotMatch(spec, /^workspace:/u, `${name}: unexpanded workspace dependency`);
      }
    }
  }
}

function inspectArchives(dir, version) {
  const files = readdirSync(dir, { withFileTypes: true });
  assert.deepEqual(
    files.map((f) => f.name).sort(),
    ['mcp.tgz', 'sdk.tgz'],
    'unexpected artifact contents',
  );
  assert.ok(
    files.every((f) => f.isFile()),
    'expected regular tarballs',
  );
  return packages.map(({ key, name }) => {
    const archive = `${key}.tgz`;
    const file = join(dir, archive);
    const options = { cwd: dir, encoding: 'utf8' };
    const entries = execFileSync('tar', ['-tzf', archive], options).trim().split(/\r?\n/u);
    for (const entry of [
      'package.json',
      'dist/index.js',
      'dist/index.cjs',
      'dist/index.d.ts',
      'dist/index.d.cts',
    ]) {
      assert.equal(
        entries.filter((p) => p === `package/${entry}`).length,
        1,
        `${name}: expected one ${entry}`,
      );
    }
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOzf', archive, 'package/package.json'], options),
    );
    checkManifest(manifest, name, version, true);
    const hash = createHash('sha512').update(readFileSync(file)).digest('hex');
    return { key, name, file, hash };
  });
}

/** Require one npm SLSA statement for this exact subject and Actions invocation. */
export function checkProvenance(body, { name, hash }, env) {
  const matches = body.attestations.filter((a) => a.predicateType === slsa);
  assert.equal(matches.length, 1, 'expected one SLSA v1 provenance attestation');
  const envelope = matches[0].bundle.dsseEnvelope;
  assert.equal(envelope.payloadType, 'application/vnd.in-toto+json');
  assert.ok(
    envelope.signatures.some((s) => s.sig),
    'missing DSSE signature',
  );
  const statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
  assert.equal(statement._type, 'https://in-toto.io/Statement/v1');
  assert.equal(statement.predicateType, slsa);
  const subject = `pkg:npm/${name.replace('@', '%40')}@${env.RELEASE_VERSION}`;
  assert.equal(statement.subject.length, 1);
  assert.equal(statement.subject[0].name, subject, 'wrong provenance subject');
  assert.equal(statement.subject[0].digest.sha512, hash, 'wrong provenance digest');
  const { buildDefinition, runDetails } = statement.predicate;
  const repo = `https://github.com/${env.GITHUB_REPOSITORY}`;
  const workflow = buildDefinition.externalParameters.workflow;
  assert.equal(workflow.repository, repo);
  assert.equal(workflow.path, workflowFile);
  assert.equal(workflow.ref, env.GITHUB_REF);
  assert.ok(
    buildDefinition.resolvedDependencies.some(
      (dep) =>
        dep.uri === `git+${repo}@${env.GITHUB_REF}` && dep.digest?.gitCommit === env.RELEASE_SHA,
    ),
    'wrong provenance commit',
  );
  assert.equal(
    runDetails.metadata.invocationId,
    `${repo}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`,
  );
}

function versionUrl(name, version) {
  return `${registry}/${name.replace('/', '%2f')}/${version}`;
}

async function readRegistry(url, budgetMs = 10_000) {
  return globalThis.fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    signal: globalThis.AbortSignal.timeout(Math.min(10_000, Math.ceil(budgetMs))),
  });
}

class PendingRead extends Error {}

function requireReadable({ status }, what) {
  const message = `${what}: HTTP ${status}`;
  if ([404, 408, 429, 500, 502, 503, 504].includes(status)) throw new PendingRead(message);
  assert.equal(status, 200, message);
}

/** Hash the official archive bytes, independently of the registry integrity field. */
export async function readTarballHash(url, read) {
  const response = await read(url);
  requireReadable(response, 'registry tarball read');
  return createHash('sha512')
    .update(Buffer.from(await response.arrayBuffer()))
    .digest('hex');
}

async function readBack(pkg, env, read) {
  const response = await read(versionUrl(pkg.name, env.RELEASE_VERSION));
  requireReadable(response, 'registry version read');
  const meta = await response.json();
  assert.equal(meta.name, pkg.name);
  assert.equal(meta.version, env.RELEASE_VERSION);
  assert.equal(
    meta.dist.integrity,
    `sha512-${Buffer.from(pkg.hash, 'hex').toString('base64')}`,
    'registry integrity mismatch',
  );
  const path = `/-/npm/v1/attestations/${pkg.name}@${env.RELEASE_VERSION}`;
  if (meta.dist.attestations == null) throw new PendingRead('provenance link not visible yet');
  const url = new URL(meta.dist.attestations.url);
  assert.equal(url.origin, registry);
  assert.equal(decodeURIComponent(url.pathname), path, 'wrong attestation endpoint');
  // Use a constructed registry URL, never a URL (or redirect) supplied by the package.
  const bundle = await read(`${registry}${path.replace(pkg.name, pkg.name.replace('/', '%2f'))}`);
  requireReadable(bundle, 'registry provenance read');
  const body = await bundle.json();
  if (Array.isArray(body.attestations) && body.attestations.length === 0)
    throw new PendingRead('provenance not visible yet');
  checkProvenance(body, pkg, env);
  return meta.dist;
}

/** Read-only gate. Only the pinned 0.4.0 incident can have a published SDK. */
export async function preflight(
  archives,
  env,
  { read, readTarballHash: hashPublic = readTarballHash },
) {
  const recovering = env.RECOVER_MCP_040 === 'true';
  if (recovering)
    assert.equal(env.RELEASE_VERSION, original040.RELEASE_VERSION, 'recovery is only for 0.4.0');
  for (const pkg of archives) {
    assert.equal(
      pkg.hash,
      env[`${pkg.key.toUpperCase()}_SHA512`],
      `${pkg.name}: archive differs from checks`,
    );
    if (recovering)
      assert.equal(pkg.hash, frozen040[pkg.key], `${pkg.name}: differs from frozen 0.4.0 archive`);
  }
  let targets = archives;
  if (recovering) {
    const [oldSdk, missingMcp] = archives;
    // Bind the old proof to this repository but never use its commit/run for the new MCP write.
    const dist = await readBack(
      oldSdk,
      { ...original040, GITHUB_REPOSITORY: env.GITHUB_REPOSITORY },
      read,
    );
    assert.equal(dist.tarball, sdkTarball040, 'unexpected SDK tarball URL');
    assert.equal(
      await hashPublic(sdkTarball040, read),
      frozen040.sdk,
      'public SDK tarball digest mismatch',
    );
    targets = [missingMcp];
  }
  for (const pkg of targets) {
    const response = await read(versionUrl(pkg.name, env.RELEASE_VERSION));
    assert.equal(
      response.status,
      404,
      `${pkg.name}: expected absent version, got HTTP ${response.status}; stopping before publish`,
    );
  }
  return targets;
}

function isTransientRead(error) {
  return (
    error instanceof PendingRead ||
    error.name === 'TimeoutError' ||
    ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(
      error.cause?.code,
    )
  );
}

async function waitForReadBack(
  pkg,
  env,
  { read, pause, now = () => globalThis.performance.now() },
) {
  const deadline = now() + readWindowMs;
  const boundedRead = (url) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw new PendingRead('registry read-back window expired');
    return read(url, remaining);
  };
  for (;;) {
    try {
      await readBack(pkg, env, boundedRead);
      return;
    } catch (error) {
      const remaining = deadline - now();
      if (!isTransientRead(error) || remaining <= 0) throw error;
      await pause(Math.min(readIntervalMs, remaining));
      if (now() >= deadline) throw error;
    }
  }
}

/** Run the same preflight immediately before writing; never retry npm publish. */
export async function release(archives, env, io) {
  const targets = await preflight(archives, env, io);
  for (const pkg of targets) {
    await io.publish(pkg.file);
    await waitForReadBack(pkg, env, io);
    console.log(
      `Verified ${pkg.name}@${env.RELEASE_VERSION} sha512:${pkg.hash} at ${env.RELEASE_SHA} (run ${env.GITHUB_RUN_ID}/${env.GITHUB_RUN_ATTEMPT})`,
    );
  }
}

/** Invoke npm on the verified archive without repacking it. */
export function publishArchive(file, run = execFileSync) {
  return run(
    'npm',
    [
      'publish',
      file,
      '--ignore-scripts',
      '--provenance',
      '--fetch-retries=0',
      '--access=public',
      '--tag=latest',
      `--registry=${registry}/`,
    ],
    { cwd: dirname(file), stdio: 'inherit' },
  );
}

async function main(command, env) {
  const version = env.RELEASE_VERSION;
  if (command !== 'inspect')
    checkTarget(env, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  if (command === 'guard') {
    for (const { name } of packages) {
      checkManifest(
        JSON.parse(readFileSync(`packages/${name.split('/')[1]}/package.json`, 'utf8')),
        name,
        version,
      );
    }
    return;
  }
  const dir = resolve(env.ARCHIVE_DIR);
  const archives = inspectArchives(dir, version);
  if (command === 'inspect') {
    for (const { key, hash } of archives) console.log(`${key}=${hash}`);
    return;
  }
  if (command === 'rehearse-recovery-040') {
    assert.equal(env.RECOVER_MCP_040, 'true', 'explicit 0.4.0 recovery required');
    await preflight(archives, env, { read: readRegistry });
    console.log(
      `0.4.0 recovery preflight passed: both frozen archives match, original SDK verified (run ${original040.GITHUB_RUN_ID}/${original040.GITHUB_RUN_ATTEMPT}), MCP absent. No writes.`,
    );
    return;
  }
  assert.equal(command, 'publish');
  assert.equal(env.RELEASE_CONFIRMED, 'true', 'explicit publish confirmation required');
  await release(archives, env, {
    read: readRegistry,
    publish: publishArchive,
    pause: delay,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.env);
}
