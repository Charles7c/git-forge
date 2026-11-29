import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';

// The production CLI deliberately has no environment switch for arbitrary API hosts.
// This test-only preload maps only the expected SDK reads to a local socket.
const port = Number(process.env.FORGE_TEST_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
process.env.GITHUB_TOKEN = 'loopback-only-github';
const request = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input);
  const base = 'https://api.github.com/repos/sample-owner/sample-repo';
  if (`${url.origin}${url.pathname}` === 'https://api.github.com/search/issues') {
    assert.deepEqual([...url.searchParams].sort(), [
      ['page', '1'],
      ['per_page', '100'],
      ['q', 'repo:sample-owner/sample-repo is:issue in:title,body "缓存" "timeout"'],
    ]);
  } else {
    assert.ok(
      [
        base,
        `${base}/labels/qa%2Fverified`,
        `${base}/issues/comments/8`,
        `${base}/issues/9`,
      ].includes(url.href),
    );
  }
  assert.equal(init?.method, 'GET');
  return request(`http://127.0.0.1:${port}${url.pathname}${url.search}`, {
    ...init,
    redirect: 'error',
  });
};
