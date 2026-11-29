# git-forge

English | [简体中文](./README.zh-CN.md)

A TypeScript SDK and a stdio MCP server for **GitHub, Gitee and AtomGit**. Applications and AI clients use the same provider adapters. The instructions below cover both published versions and installation from source. [Capability matrix](#capabilities) · [Provider notes](./docs/providers.md)

## Install and try it

From a source checkout, with Node 20 or 22 (latest patch) and pnpm 12.9.1:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:e2e
```

The last command runs local HTTP and stdio smoke tests without a token. To install or upgrade the SDK from npm, run `npm install @charles7c/git-forge@latest`. For the MCP server, use the `npx` example in [MCP client setup](#mcp-client-setup); no separate SDK install is needed.

For an unpublished checkout or an offline install, create an empty directory for archives and replace `/path/to/archives` with its absolute path. From the checkout:

```sh
pnpm --dir packages/git-forge pack --out /path/to/archives/sdk.tgz
pnpm --dir packages/git-forge-mcp pack --out /path/to/archives/mcp.tgz
```

From your application directory (with a `package.json`), run `npm install /path/to/archives/sdk.tgz /path/to/archives/mcp.tgz`. Install only `sdk.tgz` if you do not need MCP. The SDK has no third-party runtime dependencies. MCP also needs its declared third-party dependencies; an offline install requires a populated package-manager cache. Windows accepts absolute paths such as `C:/archives/sdk.tgz`.

Save as `quickstart.mjs` in the application and run `node quickstart.mjs`. This first example works without network access:

```js
import { GitClient } from '@charles7c/git-forge';
const git = new GitClient({ readonly: true, gitee: { token: process.env.GITEE_TOKEN } });
console.log(git.capabilities('gitee')['files.pushFiles']); // supported
console.log(git.capabilities('atomgit')['files.pushFiles']); // unsupported
```

To look up a label without changing it, set `GITEE_TOKEN`, `FORGE_OWNER` and `FORGE_REPO` for a repository you may read. Set `FORGE_LABEL` to the name of an existing task label, then append:

```js
const label = await git.getLabel({
  provider: 'gitee',
  owner: process.env.FORGE_OWNER,
  repo: process.env.FORGE_REPO,
  name: process.env.FORGE_LABEL,
});
console.log(label.name, label.color);
```

## Configuration

| `provider` | SDK option      | MCP process variable | Default API base                 |
| ---------- | --------------- | -------------------- | -------------------------------- |
| `github`   | `github.token`  | `GITHUB_TOKEN`       | `https://api.github.com`         |
| `gitee`    | `gitee.token`   | `GITEE_TOKEN`        | `https://gitee.com/api/v5`       |
| `atomgit`  | `atomgit.token` | `ATOMGIT_TOKEN`      | `https://api.atomgit.com/api/v5` |

Tokens are sent in `Authorization: Bearer`, not query strings. Configure only the providers you use, with the least privilege needed. The SDK takes explicit options; MCP reads its environment at startup. Set **either** `GITKIT_READONLY=1` or `GIT_FORGE_READONLY=1` for MCP; use `readonly: true` for the SDK. Otherwise writes are enabled, subject to provider permissions. A missing token disables calls to that provider, not tool discovery or the other providers. SDK endpoint overrides (`baseUrl`, `webBaseUrl`) require HTTPS except on loopback.

## Capabilities

| Domain and operation                                                  | GitHub | Gitee  | AtomGit |
| --------------------------------------------------------------------- | ------ | ------ | ------- |
| Issues: list, get, create, update, search within one repo (workspace) | Yes    | Yes    | Yes     |
| Issue label events (labeled / unlabeled / unknown)                    | Yes    | Yes    | Yes     |
| Pull requests: list, get, create, update, merge                       | Yes    | Yes    | Yes     |
| Issue and PR conversation comments: list, get, create, update, delete | Yes    | Yes    | Yes     |
| PR `state` changes through the SDK                                    | Yes    | Yes    | No (P)  |
| PR list with `head` filter                                            | Yes    | Yes    | No (P)  |
| Repositories: list, get, create, read file contents                   | Yes    | Yes    | Yes     |
| Commit author account (`author.user`)                                 | Yes    | Yes    | Yes     |
| Commits: `since` / `until` server-side window                         | Yes    | Yes    | Yes     |
| Stargazers: current count (`stargazers_count`)                        | Yes    | Yes    | Yes     |
| Stargazers: list users, and `starred_at` when asked                   | Yes    | No (P) | Yes     |
| Files: create/update, delete a single file                            | Yes    | Yes    | Yes     |
| `pushFiles`: one commit, one or more files                            | Yes    | Yes    | No (P)  |
| Branches: list/create; commits: list/get                              | Yes    | Yes    | Yes     |
| Releases: list                                                        | Yes    | Yes    | Yes     |
| Repository labels: list, get by name, create, ensure, update, delete  | Yes    | Yes    | Yes     |
| Other search; tags/reviews/notifications/Actions/discussions/gists    | No (S) | No (S) | No (S)  |

Yes = implemented, not a guarantee about a live account. P = not supported by this SDK adapter: the adapter refuses before HTTP rather than silently dropping a field or splitting a commit. S = outside this SDK's scope; there is no such method/tool. Use `capabilities(provider)` and `paramCapabilities(provider)` to choose an alternative **explicitly**. For example, single-file changes are available on AtomGit, but several such calls are not atomic.

For example, Gitee's stargazer list is unsupported even though an endpoint exists: `/stargazers` is routable but answers `[]` for every repository measured, including large ones, so declaring it unsupported is more honest than returning an empty list.

**AtomGit PR updates.** You can edit `title` or `body`. AtomGit's PR PATCH schema declares `state` as a string but does not say which values close or reopen a PR. The SDK therefore rejects the whole patch before HTTP if it contains `state`; it does not apply the other fields separately.

**Result details.** `Issue.number` is always the original identifier as a string, including leading zeros. `number_as_number` is present only for safe decimal digits; PR numbers are numeric. `Issue.labels` contains label names; `getLabel` returns a label object. Gitee `progressing` maps to `open` and `rejected` to `closed`, while `native_state` and `state_label` keep the platform's own words. `state_reason` is GitHub-only and may be absent on issues closed before the field existed. `restricted` is set only where the platform says so (Gitee `security_hole`, AtomGit `visibility_reason`). GitHub issues exclude PRs. A merged PR is `closed` with `merged: true`. A comment may link to its parent or have no `html_url`; an AtomGit PR may lack `head`. `getFileContents` reads a file, not a directory. File writes return `commit_sha` and paths. `pushFiles` accepts nonempty `create`/`update`/`delete` actions, not upsert.

**Visibility and stars.** `Repository.visibility` is a four-way answer (`public` / `private` / `internal` / `unknown`), and only a field that names the fact — `visibility: 'public'` or `public: true` — yields `public`. A bare `private: false` answers `unknown`, because GitHub Enterprise `internal` repositories report it too. `stargazers_count` is omitted rather than `0` when the payload carries no count. `Commit.author.user` is the author account only: it requires a real `login` and is never synthesised from a display name or an email, while the committer (frequently `web-flow` or a bot after a squash merge) is never substituted for it. The author block is produced from any one of the Git-side name, email or date, so an email-only commit keeps its email instead of losing it.

**Releases.** Entries are sorted newest-first locally after being retrieved, because upstream order is not reliable once pages are merged; entries without a timestamp sort last. Only GitHub reports a publication time, a release URL and a draft flag. Gitee and AtomGit report a creation time and no URL: their release pages are not addressable by a derived link (Gitee answers a 302 to a source archive for a non-browser client), so the SDK omits the field instead of fabricating one.

**Repository labels.** Use `getLabel` for a read-only lookup by name, `updateLabel` to change the definition, and `deleteLabel` to remove it from the repository (not just from one issue). Gitee uses the task-label route `/labels/{name}`, not `project_labels`. AtomGit looks up a name in a strict listing: only a complete, valid list without a match means `NOT_FOUND`. A truncated list raises `PAGINATION_LIMIT`; an invalid page or unusable name raises `PROVIDER_ERROR`.

The [SDK write example](./packages/git-forge/README.md#try-a-label-write) creates a disposable label, renames it, then deletes it by its new name. The SDK supports `description` updates only on GitHub. For Gitee and AtomGit, the SDK rejects a label update containing `description` before sending it.

Use `ensureLabel` when you want a label to exist without changing one that's already there. It matches names case-insensitively and checks a strict list before creating anything. A truncated or invalid list prevents the write. `color` is required for creation, not for matching. The check and creation are not atomic: concurrent callers can race. Label colors are normalized to `#rrggbb`; only GitHub stores a description on create. `ensureLabel` is a write operation even when the label already exists.

**Comments and events.** Use the Issue or PR comment tools for the corresponding conversation. GitHub serves ordinary PR comments through the issue-comment API; Gitee and AtomGit use separate PR comment endpoints. These tools do not operate on inline code review comments or review threads. `git_list_issue_events` reports label events oldest-first; `type: 'unknown'` means the direction of a change could not be read. Gitee and AtomGit return their operation log in a single request.

### MCP tools

The npm release `0.3.0` exposes **39 tools**. This workspace exposes **40**: it adds `git_search_issues` (`GitClient.searchIssues` in the SDK). Pass `provider`, `owner`, `repo` and a plain `query` such as `缓存 timeout`; this searches all Issue states, not PRs. See the [provider search contracts](./docs/providers.md#repository-issue-search) for matching and limits. Use the `git_` prefix on every name below (for example, `git_get_label`). SDK helpers such as `bulk` and `capabilities` are not MCP tools.

| Domain                       | git-forge tools (prefix omitted)                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issues and label events (6)  | `list_issues`, `search_issues`, `get_issue`, `create_issue`, `update_issue`, `list_issue_events`                                                      |
| Issue comments (5)           | `list_issue_comments`, `get_issue_comment`, `create_issue_comment`, `update_issue_comment`, `delete_issue_comment`                                    |
| Pull requests (5)            | `list_pull_requests`, `get_pull_request`, `create_pull_request`, `update_pull_request`, `merge_pull_request`                                          |
| PR conversation comments (5) | `list_pull_request_comments`, `get_pull_request_comment`, `create_pull_request_comment`, `update_pull_request_comment`, `delete_pull_request_comment` |
| Repositories (5)             | `list_repositories`, `get_repository`, `create_repository`, `list_stargazers`, `get_file_contents`                                                    |
| Files (3)                    | `create_or_update_file`, `delete_file`, `push_files`                                                                                                  |
| Branches and commits (4)     | `list_branches`, `create_branch`, `list_commits`, `get_commit`                                                                                        |
| Releases (1)                 | `list_releases`                                                                                                                                       |
| Repository labels (6)        | `list_labels`, `get_label`, `create_label`, `ensure_label`, `update_label`, `delete_label`                                                            |

These are git-forge names, not aliases for the [official GitHub MCP server](https://github.com/github/github-mcp-server/blob/9a72d8d38fec18c207cd924b33aa0eb3e186252c/README.md). For example, `git_get_issue` corresponds to the `get` method on its `issue_read` tool; the two servers need not accept the same arguments.

`owner` and `repo` each occupy one path segment; nested owners are not supported. Single-comment writes verify the conversation before sending the mutation. For sparse PR comments use `pullNumber` with `commentId`. See [identity checks, label-name restrictions and write confirmations](./docs/providers.md#identity-checks-and-write-confirmations).

For Issue state transitions, GitHub close reasons and verified same-PATCH label targets, see the [Hub integration guide and support matrix](./docs/issue-updates.md).

## MCP client setup

The examples use npm’s `latest` tag, so the configuration does not need editing after each release. Restart the MCP server to pick up a new release, or replace `latest` with an exact version for reproducible launches. Use `npx` from Node 20 or newer. `--yes` skips the install prompt; both examples start in read-only mode.

**Magpie** (Library → MCP Servers → Add Server) and **Cursor** (user `~/.cursor/mcp.json` or project `.cursor/mcp.json`) use `mcpServers`. For **Claude Desktop** (Settings → Developer → Edit Config, `claude_desktop_config.json`), use the same entry without `type`; `command` selects stdio.

```json
{
  "mcpServers": {
    "git-forge": {
      "type": "stdio",
      "command": "npx",
      "args": ["--yes", "@charles7c/git-forge-mcp@latest"],
      "env": {
        "GITHUB_TOKEN": "",
        "GITEE_TOKEN": "",
        "ATOMGIT_TOKEN": "",
        "GIT_FORGE_READONLY": "1"
      }
    }
  }
}
```

**ZCode** (Settings → MCP; user `~/.zcode/cli/config.json`) uses `mcp.servers`:

```json
{
  "mcp": {
    "servers": {
      "git-forge": {
        "type": "stdio",
        "command": "npx",
        "args": ["--yes", "@charles7c/git-forge-mcp@latest"],
        "env": {
          "GITHUB_TOKEN": "",
          "GITEE_TOKEN": "",
          "ATOMGIT_TOKEN": "",
          "GIT_FORGE_READONLY": "1"
        }
      }
    }
  }
}
```

Fill in only the tokens you need in your client's **private** settings. An empty string means “not configured”. If the client injects a token from its environment or secret store, omit the corresponding empty key so it does not override the secret. Do not commit tokens or assume JSON expands `$GITHUB_TOKEN` or `${GITHUB_TOKEN}`. Keep `GIT_FORGE_READONLY` set to `"1"` unless you intend to allow writes.

Merge the entry into your settings and restart the server. Seeing the expected tool count confirms the server started, **not** that a token is valid. To check repository access, run `git_get_repository` with that `provider` and the `owner` and `repo` of a repository you may read. `AUTH_MISSING` means the server did not receive a token for that provider.

**If no tools appear**, check the startup command and stderr (stdout carries the MCP protocol):

- If a Windows GUI cannot launch `npx` directly, use `"command": "cmd.exe"` and `"args": ["/d", "/c", "npx", "--yes", "@charles7c/git-forge-mcp@latest"]`. If Node and npm are not on the client's `PATH`, use the absolute-path setup below.
- If Magpie reports exit `4294963238` (`ENOENT` on Windows), check the npm debug log. If it names a missing `_npx/.../package.json`, `npx` **did** launch, but its cached installation is incomplete. Keep the command and tokens unchanged; set `npm_config_cache` in this server's `env` to a new, empty, writable directory (absolute path), then reconnect to let `npx` install the package there. There is no need to clear the shared npm cache.
- If your npm mirror has not synced the release, optionally add `"npm_config_registry": "https://registry.npmjs.org/"` to the server's `env` object.
- For offline use, install the local tarballs as described above. Set `command` to the absolute Node path from `node -p "process.execPath"`. Run `node -p "require.resolve('@charles7c/git-forge-mcp/package.json')"` from that installation, replace the trailing `package.json` with `dist/index.js`, and use that absolute path as the only `args` entry.

After initializing an MCP session, send this read-only JSON-RPC request from the client. The names below are fictional; replace them with a repository you are authorized to read.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "git_list_issues",
    "arguments": {
      "provider": "gitee",
      "owner": "sample-team",
      "repo": "example-project",
      "state": "open",
      "maxPages": 1
    }
  }
}
```

On success, parse `result.content[0].text` as a JSON array of issues. Each `number` is a string; `labels` contains names. If `result.isError` is true, read the text as an error instead.

## Paging, retries and errors

List methods aggregate in page order and deduplicate. Default `maxPages` is 10 (100 items requested per page); use a smaller limit to bound work. Gitee open/closed issue queries page two native states separately. An AtomGit closed PR query pages `closed`, `merged` and `locked` separately, up to `maxPages` each, then deduplicates by PR number. Reads retry rate limits, transport failures and retryable server errors up to three times after the first attempt. Without a server hint, reads use exponential backoff with full jitter. A valid `Retry-After` (seconds or HTTP-date) sets the earliest next attempt. If the required wait exceeds `retry.maxRetryAfterMs` (60 s by default), the SDK returns the original error without retrying. A GitHub quota reset is a fallback only for a rate-limited response with zero remaining quota. Writes do not retry by default. For multiple independent calls, `git.bulk(items, run, { concurrency: 4 })` retains input order and index: inspect each `{ ok, value }` or `{ ok, error }`. Successful items are not rolled back.

When called with `requireComplete: true`, the SDK's `git.listIssues` still returns an array on success, but rejects with non-retryable `PAGINATION_LIMIT` when another page is indicated at the `maxPages` cap. For a split Gitee query, neither native stream may be truncated. A recognized final-page header is honored; a full page with no usable hint is probed while budget remains. This detects budget truncation, not concurrent changes or pagination hints missing upstream. Without the flag, capped calls still return the items read; MCP keeps this default. In either mode, an invalid Issue list response rejects with `PROVIDER_ERROR` instead of returning an empty or partial array.

| `GitForgeError.code`      | What to do                                                                        |
| ------------------------- | --------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`        | Check required fields, identifiers, file actions and filters.                     |
| `READONLY_BLOCKED`        | A write was refused locally; keep read-only enabled unless writes are intended.   |
| `AUTH_MISSING`            | Configure the provider token and restart the MCP process.                         |
| `AUTH_INVALID`            | Check token validity, scopes and repository permissions.                          |
| `UNSUPPORTED_ON_PROVIDER` | Inspect `capability`; do not assume the filter/action was applied.                |
| `NOT_FOUND`               | Check the resource, ref and visibility to this token.                             |
| `RATE_LIMITED`            | Reduce concurrency; allow the quota to recover.                                   |
| `NETWORK_ERROR`           | Check connectivity, DNS, TLS and timeout.                                         |
| `PROVIDER_ERROR`          | Inspect `status` and `requestId` if present before retrying.                      |
| `PAGINATION_LIMIT`        | The list may be incomplete. Increase `maxPages` if exposed; do not infer absence. |

Use `error.toJSON()` for a structured SDK error (`code`, `message`, `retryable`; provider/status/requestId/capability when known). MCP reports SDK failures with `isError: true`. Offline contract tests cover the adapters; local HTTP/stdio tests cover transport, **not current hosted service behavior or permissions**.

[Provider details and API sources](./docs/providers.md) · [Architecture](./docs/architecture.md) · [Contributing and checks](./CONTRIBUTING.md) · [Changelog](./CHANGELOG.md) · [MIT license](./LICENSE)
