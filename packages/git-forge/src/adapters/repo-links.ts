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
  atomIssueAliases = false,
): string | undefined {
  if (typeof link !== 'string') return undefined;
  const api = new URL(ctx.http.baseUrl),
    web = ctx.webBaseUrl.replace(/\/$/, '');
  const apiPath = api.pathname.replace(/\/$/, '');
  const prefixes = view === 'api' ? [`${api.origin}${apiPath}/repos/`] : [`${web}/`];
  if (atomIssueAliases && ctx.http.provider === 'atomgit') {
    // Official issue examples use the API origin for web permalinks; historic self URLs use the web origin for /api/v5.
    prefixes.push(
      view === 'api'
        ? `${new URL(web).origin}${apiPath}/repos/`
        : `${api.origin}${new URL(web).pathname.replace(/\/$/, '')}/`,
    );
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
