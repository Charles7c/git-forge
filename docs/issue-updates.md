# Issue updates for ContiNew Hub / Hub 对接指南

`GitClient.updateIssue` writes platform facts. The SDK defines no board columns. `git_update_issue` is the same operation over MCP; the tool count is unchanged.

SDK 只表达平台事实，不定义看板列。旧的 `updateIssue({ provider, state: 'open' | 'closed', ... })` 继续支持动态 `Provider`。新增导出类型为 `UpdateIssueInput`（含平台的调用联合类型）、`GiteeIssueWriteState`、`GitHubIssueCloseReason`；旧 `IssueState`、`UpdateIssueParams` 和列表筛选没有扩大。

## Examples / 调用示例

```ts
import type {
  GitClient,
  GiteeIssueWriteState,
  GitHubIssueCloseReason,
  IssueState,
  Provider,
} from '@charles7c/git-forge';

// Pass your configured GitClient and an Issue number obtained from that provider.
export function moveIssue(git: GitClient, provider: Provider, number: string, state: IssueState) {
  return git.updateIssue({ provider, owner: 'example', repo: 'demo', number, state });
}

export function closeGitHub(git: GitClient, number: number, reason: GitHubIssueCloseReason) {
  return git.updateIssue({
    provider: 'github',
    owner: 'example',
    repo: 'demo',
    number,
    state: 'closed',
    state_reason: reason,
  });
}

export function moveGitee(git: GitClient, number: string, state: GiteeIssueWriteState) {
  return git.updateIssue({ provider: 'gitee', owner: 'example', repo: 'demo', number, state });
}

// Enumerate repository labels, not the Issue's current labels. Choose exact catalog names.
export async function closeWithLabels(git: GitClient, number: number, targetNames: string[]) {
  const ref = { provider: 'github' as const, owner: 'example', repo: 'demo' };
  const catalog = await git.listLabels({ ...ref, requireComplete: true, maxPages: 100 });
  if (!targetNames.every((name) => catalog.some((label) => label.name === name))) {
    throw new Error('Choose existing catalog labels');
  }
  return git.updateIssue({ ...ref, number, state: 'closed', labels: targetNames });
}
```

## Support matrix / 支持矩阵

| Provider                    | State intent / 可写状态                                                            | Label target in the same PATCH / 同次更新标签                                                                      | Confirmation / Hub 确认字段                                                                                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub                      | `open`, `closed`; with `closed` only: `state_reason: 'completed' \| 'not_planned'` | Existing names resolve to ID references. `[]` clears, commas are literal. No label creation or suggestion request. | `number`, `state`, `state_reason` if supplied by GitHub, `labels`; no manufactured `native_state`.                                                                                                                              |
| Gitee                       | `open`, `progressing`, `closed`. `rejected` is observable only.                    | Nonempty exact names as one comma-separated form field. `[]` and names containing commas refused locally.          | `native_state` carries the raw value. `state` folds `progressing` to `open`, `rejected` to `closed`; `state_label` is display text.                                                                                             |
| AtomGit ordinary repository | `open` → `reopen`; `closed` → `close`. No enterprise workflow or `status` write.   | Same native CSV restrictions, in a JSON request. `labels` is absent on state-only writes.                          | Original `number` (including leading zeros); `open` and `opened` both normalize to `state: open`, with the original `native_state` preserved. Actual `labels`; `issue_state`/`state_label` are workflow text, not close status. |

**GitHub planning status / 计划状态。** `listIssues`, `getIssue` and update receipts expose `issue.status` separately from `state` and `state_reason`. Use `status.category` for workflow decisions: it is a stable, open-ended key. `status.name` is customizable display text; `status.id` retains its source type. An absent key means no status was reported (including never set); an explicit `null` stays `null`. Neither implies Backlog. Gitee and AtomGit do not expose this field.

写入时用显示名，例如 `git.updateIssue({ provider: 'github', owner, repo, number, status: 'In progress' })`。省略 `status` 不发送该键。REST 没有状态目录，不能从可自定义的名字判断其分类，因此 `status` 不与 `state` 或 `state_reason` 混传；组合输入在请求前拒绝。GitHub 自行推导二值状态和关闭原因；SDK 核对回执中的状态名，返回平台实际给出的各项事实，不按名称推断工作流。

**GitHub close reasons.** [Update an issue](https://docs.github.com/en/rest/issues/issues#update-an-issue) says `state_reason` is ignored unless `state` changes. Before changing any GitHub Issue, the SDK performs a fixed repository-scoped detail GET because the Issues endpoint also serves PRs. It requires a positive ID, native state and a matching ordinary Issue `html_url` (`/issues/N`, not `/pull/N`); the shared API self URL alone cannot establish the type. Thus a `pull_request` key (even null), missing identity or contradictory links prevents the PATCH. A valid target receives at most one PATCH, even if the transport normally retries writes. GitHub alone compares positive safe decimal Issue numbers numerically (`"0007"` can return `7`); the SDK returns the response number. Only owner/repo spelling is case-insensitive. Changing only the reason on an already closed Issue is not guaranteed; the SDK returns success only if the response confirms the requested facts. It never reopens/recloses or retries a mutation to force the result.

**Self-hosted Issue links / 自建实例。** With only `baseUrl: 'https://git.example.invalid/api/v3'`, GitHub Enterprise expects Issue web links under `https://git.example.invalid/`, not `github.com`. An installation at `/forge/api/v3` keeps `/forge` as the web mount. The same rule applies to self-hosted Gitee and AtomGit `/api/v5`. Explicit `webBaseUrl` always pins the accepted web root instead. Public GitHub still uses `github.com`; public AtomGit also documents API-host Issue permalinks. A nonstandard proxy path does not establish a new web mount: set `webBaseUrl` explicitly for a private UI. The SDK does not fetch these web links or change how it generates `Branch.html_url`.

标准自建 API 末尾的 `/api/v3` 或 `/api/v5` 只用于从已配置地址推导工单网页根路径，不从响应提取可信域。推导出的实例地址替代公共默认值；同名公共仓库、错误仓库和 PR 链接不能证明目标是本实例的普通 Issue。分离部署或非标准代理请显式设置 `webBaseUrl`。

**Gitee / AtomGit.** [Gitee Swagger](https://gitee.com/api/v5/doc_json) and [AtomGit OpenAPI](https://api.atomgit.com/.well-known/openapi.json) specify an owner-scoped PATCH with `repo` and the original Issue number. Gitee uses form data. AtomGit requires JSON `repo` and `title`: if title is omitted, the SDK reads the same number, verifies the number, repository scope, native state and nonblank title, and sends it unchanged. Supplied API/HTML links, repository URLs, full names and slugs must agree. AtomGit recognizes its documented `owner / repo` spelling and API-host permalinks. No provider-returned URL is followed. This is not compare-and-swap: a concurrent title change can race the PATCH. An empty AtomGit success acknowledgement requires a GET of that same Issue; an acknowledgement is never converted into a fictitious Issue.

**Label semantics.** Omit `labels` to leave labels untouched. Supply the **complete target**, never a delta. Nonempty targets require a complete, valid repository label catalog; an unknown exact spelling is `NOT_FOUND` and sends no PATCH. Catalog enumeration uses `listLabels` / `git_list_labels` with `requireComplete: true` (`maxPages` default 10, hard cap 100); budget exhaustion is `PAGINATION_LIMIT`, not absence. GitHub checks IDs supplied on the receipt against the catalog IDs actually sent, independently of response label order. A different ID under the same name is not success. GitHub documents replacement and clearing, but silently drops changes without push access. Gitee and AtomGit document CSV names (2–20 characters, no special characters); their Issue PATCH does not promise replacement or clearing. For supported nonempty targets the SDK sends **one** PATCH and compares the actual returned set regardless of order. Retained extra labels, missing labels and missing label evidence are errors, never a replacement success. The SDK never reads existing Issue labels to merge/write them back, or creates/renames a label. Native name-based APIs cannot lock the repository catalog against concurrent renames/deletions.

**身份确认。** GitHub 每次更新先在固定仓库、编号上 GET 核验普通 Issue；即便只清空标签，PR、畸形标志或身份矛盾也不发 PATCH。GitHub 的正安全十进制编号可带前导零；原生平台仍逐字核对。AtomGit 取标题和读回时核对仓库、编号及已提供的身份链接，`opened` 与 `open` 都映射为 `state: open`，`native_state` 原样保留。GitHub 回执里若出现同名异 ID 标签，返回错误且不重发。

**错误与并发。** 不支持的平台意图（如 AtomGit `progressing`、Gitee 关闭原因、原生 CSV 空集或含逗号标签）拒绝整次更新；非法输入（如 `rejected`、不带 `closed` 的关闭原因）为 `INVALID_ARGUMENT`。Hub 应以成功返回的 `number/state/native_state/state_reason/labels` 为准；`issue_state` 只在原始回执含该字符串时提供，不能证明 Issue 已关闭。GitHub 不保证已关闭工单能直接换原因；绝不自动重开再关闭。Gitee、AtomGit 不承诺空串清空或非空 CSV 必然全量替换，实际集合不符即 `PROVIDER_ERROR`。未传 `labels` 不发送该字段，不读取并覆写原标签。AtomGit 为满足必填 `title` 的读后写不是原子操作。如 PATCH 后确认失败，远端状态可能已变更：刷新工单核对，不要盲目重试。

**Hub transport 接入。** 对目标 API 放行 SDK 所需的有限只读请求：工单或评论的身份预检、严格分页的标签目录，以及空回执后的同目标读回。严格分页保留已见总页数或 Link 页码的下界；后续短页、空页或消失的响应头不能提前结束。Gitee 的 Issue PATCH 正文是 `application/x-www-form-urlencoded`，不是 JSON。公共 AtomGit 的 `https://atomgit.com` 与 `https://gitcode.com` 均可返回 `/owner/repo/issues/{原编号}` 或 `/owner/repo/-/issues/{原编号}`；这些仅是网页证据，不是请求地址，自建实例也不会因此信任公共别名。

SDK 在进入异步流程前固定评论写入参数；同一参数对象并发复用时，预检、写入和读回仍对应各自的原始目标。Hub 升级 SDK 时应以实际安装版本复跑并发编辑/删除、`00205` 网页回执、跨页目录及 Gitee 表单的 transport 回归。上述行为已在 git-forge 的离线 transport 上验证，尚未在 Hub 验证，未操作线上工单。
