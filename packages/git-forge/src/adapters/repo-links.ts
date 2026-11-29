import type { Provider, RepoRef } from '../core/types.js';
import type { AdapterCtx } from './types.js';

/** GitHub folds ASCII owner/repository spelling, not the endpoint, issue code or any other path. */
export function sameRepoSegment(provider: Provider, actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  const fold = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return provider === 'github' ? fold(actual) === fold(expected) : actual === expected;
}

/** Match only configured origins and literal repository segments. Returned links are evidence, not destinations. */
export function repoTail(
  ctx: AdapterCtx,
  p: RepoRef,
  link: unknown,
  view: 'api' | 'web',
  issueEvidence = false,
): string | undefined {
  if (typeof link !== 'string') return undefined;
  const api = new URL(ctx.http.baseUrl);
  const apiPath = api.pathname.replace(/\/$/, '');
  // GitHub conversation comments and their parents belong to the same Issues API installation.
  const webBases = ((issueEvidence || ctx.http.provider === 'github') && ctx.issueLinks?.web) || [
    ctx.webBaseUrl,
  ];
  const prefixes =
    view === 'api'
      ? [`${api.origin}${apiPath}/repos/`]
      : webBases.map((base) => `${base.replace(/\/$/, '')}/`);
  if (issueEvidence && view === 'api' && ctx.http.provider === 'atomgit') {
    // Historic AtomGit self URLs use the web origin for /api/v5, never the reverse for an explicit UI override.
    const alias = ctx.issueLinks?.apiAlias ?? new URL(ctx.webBaseUrl).origin;
    prefixes.push(`${alias}${apiPath}/repos/`);
  }
  for (const prefix of prefixes) {
    if (!link.startsWith(prefix)) continue;
    const [owner, repo, ...rest] = link.slice(prefix.length).split('/');
    if (
      sameRepoSegment(ctx.http.provider, owner, encodeURIComponent(p.owner)) &&
      sameRepoSegment(ctx.http.provider, repo, encodeURIComponent(p.repo))
    )
      return rest.join('/');
  }
  return undefined;
}
