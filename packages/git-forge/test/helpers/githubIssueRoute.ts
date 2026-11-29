import type { RepoRef } from '../../src/core/types.js';
import type { MockRoute } from './mockFetch.js';
import { jsonResponse } from './mockFetch.js';
import { REPO } from './clientHarness.js';

/** Expected ordinary Issue on a fixed GitHub detail GET, separate from the write receipt. */
export function githubIssueRoute(number: number, repo: RepoRef = REPO, state = 'open'): MockRoute {
  const url = `https://api.github.com/repos/${repo.owner}/${repo.repo}/issues/${number}`;
  return {
    match: url,
    method: 'GET',
    responses: [
      jsonResponse({
        id: 7100 + number,
        number,
        title: 'Existing issue',
        state,
        url,
        html_url: `https://github.com/${repo.owner}/${repo.repo}/issues/${number}`,
        labels: [],
      }),
    ],
  };
}
