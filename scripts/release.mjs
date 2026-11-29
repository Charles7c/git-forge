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

async function readRegistry(url) {
  return globalThis.fetch(url, {
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(10000),
  });
}

async function readBack(pkg, env, read) {
  const response = await read(versionUrl(pkg.name, env.RELEASE_VERSION));
  assert.equal(response.status, 200, `registry version read: HTTP ${response.status}`);
  const meta = await response.json();
  assert.equal(meta.name, pkg.name);
  assert.equal(meta.version, env.RELEASE_VERSION);
  assert.equal(
    meta.dist.integrity,
    `sha512-${Buffer.from(pkg.hash, 'hex').toString('base64')}`,
    'registry integrity mismatch',
  );
  const path = `/-/npm/v1/attestations/${pkg.name}@${env.RELEASE_VERSION}`;
  const url = new URL(meta.dist.attestations.url);
  assert.equal(url.origin, registry);
  assert.equal(decodeURIComponent(url.pathname), path, 'wrong attestation endpoint');
  // Use a constructed registry URL, never a URL (or redirect) supplied by the package.
  const bundle = await read(`${registry}${path.replace(pkg.name, pkg.name.replace('/', '%2f'))}`);
  assert.equal(bundle.status, 200, `registry provenance read: HTTP ${bundle.status}`);
  checkProvenance(await bundle.json(), pkg, env);
}

/** Refuse all collisions up front. Never retry writes; retry only public registry reads. */
export async function release(archives, env, { read, publish, pause }) {
  for (const pkg of archives) {
    assert.equal(
      pkg.hash,
      env[`${pkg.key.toUpperCase()}_SHA512`],
      `${pkg.name}: archive differs from checks`,
    );
    const response = await read(versionUrl(pkg.name, env.RELEASE_VERSION));
    assert.equal(
      response.status,
      404,
      `${pkg.name}: expected absent version, got HTTP ${response.status}; stopping before publish`,
    );
  }
  for (const pkg of archives) {
    await publish(pkg.file);
    for (let attempt = 1; ; attempt++) {
      try {
        await readBack(pkg, env, read);
        console.log(
          `Verified ${pkg.name}@${env.RELEASE_VERSION} sha512:${pkg.hash} at ${env.RELEASE_SHA}`,
        );
        break;
      } catch (error) {
        if (attempt === 4) throw error;
        await pause(attempt * 5000);
      }
    }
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
