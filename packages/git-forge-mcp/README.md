# @charles7c/git-forge-mcp

A local stdio MCP server for GitHub, Gitee and AtomGit. The npm release `0.3.0` exposes 39 tools; the workspace exposes 40. Its new read-only `git_search_issues` accepts `provider`, `owner`, `repo`, plain keywords (`query`) and optional `maxPages`. It searches across all Issue states; see the [provider search contracts](https://github.com/charles7c/git-forge/blob/main/docs/providers.md#repository-issue-search). Node 20+ required.

For Magpie or Cursor, add the entry below. `npx` requests the release tagged `latest` on npm and installs its SDK dependency. Restart the server to pick up a new release; replace `latest` with an exact version if you need reproducible launches.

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

Fill in only the tokens for the providers you use, in private client settings. If the client injects a secret separately, omit its empty entry here. Restart the server after changing tokens. Listing the expected tools confirms startup, not authentication; use `git_get_repository` on a repository you may read to check access. The example blocks writes locally; remove `GIT_FORGE_READONLY` only if you intend to allow writes.

After initializing a session, send this read-only request. Replace the fictional owner and repository with one you can read, and `docs` with an existing task label:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "git_get_label",
    "arguments": {
      "provider": "gitee",
      "owner": "sample-team",
      "repo": "example-project",
      "name": "docs"
    }
  }
}
```

On success, parse `result.content[0].text` as a label object. Gitee uses task labels, not `project_labels`. On AtomGit, lookup by name needs a complete, valid label list: `PAGINATION_LIMIT` or `PROVIDER_ERROR` does not mean the label is absent.

Use `git_update_label` to change a repository label and `git_delete_label` to remove its definition, not to detach it from one issue. To rename, pass the current `name` and a `newName`; use the new name for later calls. The SDK rejects label updates containing `description` on Gitee and AtomGit before sending them. `git_ensure_label` leaves an existing label unchanged; it needs `color` only to create one. It is a write tool even if the label already exists.

Use `git_update_pull_request` to edit a PR without merging it. For AtomGit, pass `title` or `body`, not `state`: AtomGit documents a string field but not its transition values, so the SDK rejects a patch containing `state` before sending it.

Ordinary Issue and PR conversation comments now have get, update and delete tools in addition to list and create. Choose the tool for the parent conversation: GitHub shares the issue-comment API, but Gitee and AtomGit route PR comments separately. These tools do not manage review threads. GitHub verifies the parent Issue/PR. For sparse Gitee or AtomGit PR comments, pass `pullNumber` alongside `commentId` to verify membership. A failed preflight does not send PATCH or DELETE. Use a single path segment for each of `owner` and `repo`.

For an offline installation, install the local SDK and MCP tarballs together and use the absolute paths to Node and the installed `dist/index.js`. The setup guide covers this and Windows `npx` troubleshooting. Stdout carries the protocol; stderr carries the startup banner.

[Magpie, Claude Desktop, Cursor and ZCode setup](https://github.com/Charles7c/git-forge#mcp-client-setup) · [简体中文](https://github.com/Charles7c/git-forge/blob/main/README.zh-CN.md) · [MIT](./LICENSE).
