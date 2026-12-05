# @charles7c/git-forge

TypeScript SDK for GitHub, Gitee and AtomGit. Version `0.3.0` added repository label management, pull request updates and single-comment operations. Version `0.4.0` adds `git.searchIssues({ provider, owner, repo, query })`. Its MCP counterpart, `git_search_issues`, brings the companion server to 40 tools, up from 39 in `0.3.0`. Supply plain keywords, not a query expression. The method searches all Issue states and rejects incomplete results; see the [provider search contracts](https://github.com/charles7c/git-forge/blob/main/docs/providers.md#repository-issue-search). The SDK requires Node 20+ and ships ESM and CommonJS with type declarations and no third-party runtime dependencies.

To install or upgrade to the release tagged `latest` on npm, run `npm install @charles7c/git-forge@latest`. Commit your project's lockfile to reproduce that installation. For an offline installation, build the source and install the local SDK tarball (`pnpm --dir packages/git-forge pack`).

```js
import { GitClient } from '@charles7c/git-forge';
const git = new GitClient({ readonly: true });
console.log(git.capabilities('gitee')['files.pushFiles']); // supported, no HTTP
```

To look up a repository label, set `GITEE_TOKEN`, `FORGE_OWNER`, `FORGE_REPO` and `FORGE_LABEL` (an existing task label). Save the example as `label.mjs` and run `node label.mjs`:

```js
import { GitClient } from '@charles7c/git-forge';
const git = new GitClient({ readonly: true, gitee: { token: process.env.GITEE_TOKEN } });
const label = await git.getLabel({
  provider: 'gitee',
  owner: process.env.FORGE_OWNER,
  repo: process.env.FORGE_REPO,
  name: process.env.FORGE_LABEL,
});
console.log(label.name, label.color);
```

### GitHub Issue planning status

`listIssues` and `getIssue` expose GitHub's `status` separately from `state` and `state_reason`. Use `status.category` for workflow decisions; new keys pass through unchanged. The display `name` is customizable. An Issue with no status set can omit the key; an explicit `null` stays `null`. Neither means Backlog.

To update it, pass the exact display name: `git.updateIssue({ provider: 'github', owner, repo, number, status: 'In progress' })`. Omit `state` and `state_reason`: GitHub determines them, and the SDK returns the confirmed planning status alongside the actual state. Gitee and AtomGit do not expose planning status.

### Try a label write

Use this example only in a disposable repository: it creates a label, renames it, then deletes it by the new name. Save it in a separate `.mjs` file, with `GITEE_TOKEN` (write permission), `FORGE_OWNER` and `FORGE_REPO` set. It generates its own label name rather than reusing `FORGE_LABEL`.

```js
import { randomUUID } from 'node:crypto';
import { GitClient } from '@charles7c/git-forge';
const git = new GitClient({ gitee: { token: process.env.GITEE_TOKEN } });
const ref = { provider: 'gitee', owner: process.env.FORGE_OWNER, repo: process.env.FORGE_REPO };
const name = `demo-${randomUUID().slice(0, 8)}`;
await git.createLabel({ ...ref, name, color: '#0969da' });
const renamed = await git.updateLabel({ ...ref, name, newName: `${name}-done`, color: '#1a7f37' });
await git.deleteLabel({ ...ref, name: renamed.name });
```

- `getLabel` reads the definition; `ensureLabel` creates it only when absent. Use `updateLabel` to change an existing label and `deleteLabel` to delete its definition from the repository, not to detach it from one issue. `ensureLabel`, `updateLabel` and `deleteLabel` require a write-enabled client. On Gitee and AtomGit, the SDK rejects label updates containing `description` before sending them.
- Gitee uses task labels, not `project_labels`. AtomGit looks up a name in a strict listing: a truncated list (`PAGINATION_LIMIT`) or malformed catalog (`PROVIDER_ERROR`) does not mean the label is absent.
- `updatePullRequest` edits a PR without merging it. For AtomGit, pass `title` or `body`, not `state`. AtomGit documents `state` as a string but does not define transition values, so the SDK rejects a patch containing `state` before sending it.
- For ordinary Issue or PR conversation comments, use `getIssueComment` / `getPullRequestComment`, `updateIssueComment` / `updatePullRequestComment`, or `deleteIssueComment` / `deletePullRequestComment`. GitHub uses the issue-comment API for both; Gitee and AtomGit route them separately. These are not review threads. GitHub checks the parent Issue resource; Gitee and AtomGit check PR comment type before mutating. Supply optional `pullNumber` to corroborate sparse PR comment detail. `owner` and `repo` are single path segments; see the [provider contract](https://github.com/charles7c/git-forge/blob/main/docs/providers.md#identity-checks-and-write-confirmations) for name restrictions and confirmation reads.

See the [changelog](https://github.com/Charles7c/git-forge/blob/main/CHANGELOG.md) for earlier version changes.

Configure each provider explicitly (`github.token`, `gitee.token`, `atomgit.token`) before reading from your own repository. For installation and platform differences, see the [English guide](https://github.com/Charles7c/git-forge#readme) or [简体中文](https://github.com/Charles7c/git-forge/blob/main/README.zh-CN.md). [MIT](./LICENSE).
