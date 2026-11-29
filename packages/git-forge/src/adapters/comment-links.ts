import type { HttpResponse } from '../core/http.js';
import type { RepoRef } from '../core/types.js';
import type { AdapterCtx } from './types.js';
import { objectRow } from './write-confirmation.js';

type Kind = 'issues' | 'pulls';
type Ref = RepoRef & { commentId: number };

/** Match literal routing syntax before decoding anything. Only GitHub's two repository
 * segments are ASCII case-insensitive; never fold the API prefix, resource path or fragment. */
function tail(ctx: AdapterCtx, p: RepoRef, link: unknown, view: 'api' | 'web'): string | undefined {
  if (typeof link !== 'string') return undefined;
  const api = new URL(ctx.http.baseUrl);
  const base =
    view === 'api'
      ? `${api.origin}${api.pathname.replace(/\/$/, '')}/repos/`
      : `${ctx.webBaseUrl.replace(/\/$/, '')}/`;
  if (!link.startsWith(base)) return undefined;
  const [owner, repo, ...rest] = link.slice(base.length).split('/');
  const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const same = (actual: string | undefined, expected: string): boolean =>
    ctx.http.provider === 'github'
      ? actual !== undefined && fold(actual) === fold(encodeURIComponent(expected))
      : actual === encodeURIComponent(expected);
  return same(owner, p.owner) && same(repo, p.repo) ? rest.join('/') : undefined;
}
function fromPath(path: string | undefined, domain: string): number | undefined {
  if (!path?.startsWith(domain + '/')) return undefined;
  const n = Number(path.slice(domain.length + 1));
  return Number.isSafeInteger(n) && n > 0 && path === `${domain}/${n}` ? n : undefined;
}
function bad(ctx: AdapterCtx, response: HttpResponse): never {
  throw ctx.http.invalidResponse(
    response,
    'Missing, conflicting or noncanonical comment identity link',
  );
}
function supplied(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** Validate all known self/parent/permalink evidence and return a corroborated parent number.
 * These values are evidence only. The transport never receives an upstream URL. */
export function commentParent(
  ctx: AdapterCtx,
  p: Ref,
  domain: Kind,
  row: Record<string, unknown>,
  response: HttpResponse,
): number | undefined {
  const gh = ctx.http.provider === 'github';
  const resource = gh ? 'issues' : domain;
  const webDomain =
    domain === 'issues'
      ? 'issues'
      : gh
        ? 'pull'
        : ctx.http.provider === 'gitee'
          ? 'pulls'
          : 'merge_requests';
  let n: number | undefined;
  function observe(number: number | undefined): void {
    if (number === undefined || (n !== undefined && n !== number)) bad(ctx, response);
    n = number;
  }
  function check(name: string, value: unknown): void {
    if (!supplied(value)) return;
    if (name === 'self') {
      if (tail(ctx, p, value, 'api') !== `${resource}/comments/${p.commentId}`) bad(ctx, response);
    } else if (name === 'html') {
      const path = tail(ctx, p, value, 'web');
      const fragment = `#${gh ? 'issuecomment-' : 'note_'}${p.commentId}`;
      if (!path?.endsWith(fragment)) bad(ctx, response);
      observe(fromPath(path.slice(0, -fragment.length), webDomain));
    } else if (name === 'issue') {
      if (!gh && domain !== 'issues') bad(ctx, response);
      observe(fromPath(tail(ctx, p, value, 'api'), 'issues'));
    } else {
      if (domain !== 'pulls') bad(ctx, response);
      observe(
        fromPath(tail(ctx, p, value, 'api'), 'pulls') ??
          fromPath(tail(ctx, p, value, 'web'), webDomain),
      );
    }
  }
  check('self', row.url);
  check('html', row.html_url);
  check('issue', row.issue_url);
  check('pull', row.pull_request_url);
  if (supplied(row._links)) {
    const links = objectRow(row._links);
    if (!links) bad(ctx, response);
    for (const [name, kind] of [
      ['self', 'self'],
      ['html', 'html'],
      ['issue', 'issue'],
      ['pull_request', 'pull'],
      ['pull', 'pull'],
    ] as const) {
      if (supplied(links[name])) {
        const value = links[name];
        const href = typeof value === 'string' ? value : objectRow(value)?.href;
        if (!supplied(href)) bad(ctx, response);
        check(kind, href);
      }
    }
  }
  if (gh && !supplied(row.issue_url)) bad(ctx, response);
  return n;
}

/** Check the separately fetched GitHub Issues entity, including conflicting optional PR links. */
export function githubParentMatches(
  ctx: AdapterCtx,
  p: RepoRef,
  issue: Record<string, unknown>,
  n: number,
  domain: Kind,
): boolean {
  const isPull = 'pull_request' in issue;
  if (isPull !== (domain === 'pulls') || tail(ctx, p, issue.url, 'api') !== `issues/${n}`)
    return false;
  if (supplied(issue.repository_url) && tail(ctx, p, issue.repository_url, 'api') !== '')
    return false;
  if (
    supplied(issue.html_url) &&
    tail(ctx, p, issue.html_url, 'web') !== `${isPull ? 'pull' : 'issues'}/${n}`
  )
    return false;
  if (!isPull) return true;
  const pr = objectRow(issue.pull_request);
  if (!pr || tail(ctx, p, pr.url, 'api') !== `pulls/${n}`) return false;
  return (['html_url', 'diff_url', 'patch_url'] as const).every(
    (k) =>
      !supplied(pr[k]) ||
      tail(ctx, p, pr[k], 'web') ===
        `pull/${n}${k === 'html_url' ? '' : k === 'diff_url' ? '.diff' : '.patch'}`,
  );
}
