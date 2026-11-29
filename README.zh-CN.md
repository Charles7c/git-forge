# git-forge

[English](./README.md) | 简体中文

面向 **GitHub、Gitee 和 AtomGit** 的 TypeScript SDK 与 stdio MCP 服务。应用与 AI 客户端共享平台适配器。下面分别说明如何安装已发布的版本和如何从源码安装。[能力矩阵](#能力矩阵) · [平台差异](./docs/providers.md)

## 安装与快速开始

在源码根目录使用 Node 20 或 22（最新补丁版本）与 pnpm 12.9.1：

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:e2e
```

最后一条命令运行本地 HTTP 与 stdio 测试，不需要令牌。要从 npm 安装或升级 SDK，运行 `npm install @charles7c/git-forge@latest`。只用 MCP 服务时，按[客户端接入](#mcp-客户端接入)中的 `npx` 示例启动即可，不必单独安装 SDK。

使用未发布的源码或离线安装时，先建一个空目录存放归档，将 `/path/to/archives` 替换为它的绝对路径，然后在源码根目录执行：

```sh
pnpm --dir packages/git-forge pack --out /path/to/archives/sdk.tgz
pnpm --dir packages/git-forge-mcp pack --out /path/to/archives/mcp.tgz
```

在已有 `package.json` 的应用目录运行 `npm install /path/to/archives/sdk.tgz /path/to/archives/mcp.tgz`。只使用 SDK 时仅安装 `sdk.tgz` 即可。SDK 无第三方运行时依赖；MCP 仍需要它声明的第三方依赖，离线安装须预先备好包管理器缓存。Windows 可使用 `C:/archives/sdk.tgz` 这类绝对路径。

在应用目录保存 `quickstart.mjs`，运行 `node quickstart.mjs`。这个示例完全不需要联网：

```js
import { GitClient } from '@charles7c/git-forge';
const git = new GitClient({ readonly: true, gitee: { token: process.env.GITEE_TOKEN } });
console.log(git.capabilities('gitee')['files.pushFiles']); // supported
console.log(git.capabilities('atomgit')['files.pushFiles']); // unsupported
```

要按名称查询标签而不修改它，请配置 `GITEE_TOKEN`，将 `FORGE_OWNER` 和 `FORGE_REPO` 设为有权读取的仓库，`FORGE_LABEL` 设为该仓库已有的任务标签名，再追加：

```js
const label = await git.getLabel({
  provider: 'gitee',
  owner: process.env.FORGE_OWNER,
  repo: process.env.FORGE_REPO,
  name: process.env.FORGE_LABEL,
});
console.log(label.name, label.color);
```

## 配置

| `provider` | SDK 选项        | MCP 进程环境变量 | 默认 API 基址                    |
| ---------- | --------------- | ---------------- | -------------------------------- |
| `github`   | `github.token`  | `GITHUB_TOKEN`   | `https://api.github.com`         |
| `gitee`    | `gitee.token`   | `GITEE_TOKEN`    | `https://gitee.com/api/v5`       |
| `atomgit`  | `atomgit.token` | `ATOMGIT_TOKEN`  | `https://api.atomgit.com/api/v5` |

三平台均通过 `Authorization: Bearer` 发送令牌，不放入 URL。只配置所需平台，使用最小权限。SDK 接收显式配置，MCP 启动时读取环境。MCP 设置 `GITKIT_READONLY=1` **或** `GIT_FORGE_READONLY=1` 即开启只读；SDK 传 `readonly: true`。默认允许写，实际取决于平台权限。缺少某个平台的令牌不影响工具发现及其他平台。SDK 可覆盖 `baseUrl`、`webBaseUrl`，除回环地址外必须使用 HTTPS。

## 能力矩阵

| 能力域与操作                                           | GitHub     | Gitee      | AtomGit    |
| ------------------------------------------------------ | ---------- | ---------- | ---------- |
| Issue：列表、详情、创建、修改、单仓搜索（工作区）      | 支持       | 支持       | 支持       |
| Issue 标签变更事件（labeled / unlabeled / unknown）    | 支持       | 支持       | 支持       |
| PR：列表、详情、创建、修改、合并                       | 支持       | 支持       | 支持       |
| Issue 与 PR 普通对话评论：列表、单查、创建、修改、删除 | 支持       | 支持       | 支持       |
| 通过 SDK 修改 PR 的 `state`                            | 支持       | 支持       | 不支持 (P) |
| PR 列表按 `head` 过滤                                  | 支持       | 支持       | 不支持 (P) |
| 仓库：列表、详情、创建、读取文件内容                   | 支持       | 支持       | 支持       |
| 提交作者平台账号（`author.user`）                      | 支持       | 支持       | 支持       |
| 提交列表 `since` / `until` 服务端时间窗                | 支持       | 支持       | 支持       |
| Star：当前数（`stargazers_count`）                     | 支持       | 支持       | 支持       |
| Star：加星用户列表，需要时带 `starred_at`              | 支持       | 不支持 (P) | 支持       |
| 文件：创建/更新、删除单个文件                          | 支持       | 支持       | 支持       |
| `pushFiles`：一个或多个文件合为单个提交                | 支持       | 支持       | 不支持 (P) |
| 分支：列出/创建；提交：列出/详情                       | 支持       | 支持       | 支持       |
| 发行版：列表                                           | 支持       | 支持       | 支持       |
| 仓库标签：列出、按名查询、创建、确保存在、修改、删除   | 支持       | 支持       | 支持       |
| 其他搜索、Tag、审查、通知、Actions、讨论、Gist         | 未实现 (S) | 未实现 (S) | 未实现 (S) |

「支持」指已实现，并非线上账号的成功保证。P 表示该适配器不支持此操作或参数，发请求前即拒绝，不会悄悄忽略字段或将一次提交拆成多次。S 表示超出本 SDK 范围，没有对应方法或工具。可用 `capabilities(provider)` 与 `paramCapabilities(provider)` 检查后**显式选择**替代方案。例如 AtomGit 可逐文件写入，但多个这样的调用不具备原子性。

例如，Gitee 的 Star 列表虽然有端点，适配器仍不支持：`/stargazers` 路由可通，但对实测的每个仓库（包括大仓库）都返回 `[]`，因此标为不支持比返回空列表更诚实。

**AtomGit PR 更新。** 可以修改 `title` 或 `body`。AtomGit 的 PR PATCH 文档将 `state` 声明为字符串，但没有说明用哪些值关闭或重新打开 PR。SDK 因此在发请求前拒绝包含 `state` 的整个更新，不会只修改其中的其他字段。

**返回值差异。** `Issue.number` 始终为保留前导零的原始编号字符串，仅在纯十进制且数值安全时附带 `number_as_number`；PR 编号为数值。`Issue.labels` 是标签名称数组，`getLabel` 则返回标签对象。Gitee `progressing` 归入 `open`、`rejected` 归入 `closed`，同时 `native_state` 与 `state_label` 保留平台自己的用词。`state_reason` 仅 GitHub 提供，且在早于该字段存在的已关闭 Issue 上会缺失。`restricted` 只在平台明确标记时出现（Gitee `security_hole`、AtomGit `visibility_reason`）。GitHub 的 Issue 列表排除 PR。已合并 PR 为 `closed` 且 `merged: true`。评论链接可能指向父条目，也可能没有 `html_url`；AtomGit PR 的 `head` 可缺失。`getFileContents` 只读文件，不列目录。文件写入返回 `commit_sha` 与路径；`pushFiles` 接受非空的 `create`/`update`/`delete` 操作列表，而非 upsert。

**可见性与 Star。** `Repository.visibility` 是四值答案（`public` / `private` / `internal` / `unknown`），且只有直接说明事态的字段——`visibility: 'public'` 或 `public: true`——才会得到 `public`。单独的 `private: false` 返回 `unknown`，因为 GitHub Enterprise 的 `internal` 仓库也会返回它。平台未返回计数时 `stargazers_count` 会被省略而不是填 `0`。`Commit.author.user` 只取作者侧账号：必须有真实 `login`，绝不用显示名或邮箱合成；committer（squash 合并后常是 `web-flow` 或机器人）也不用来顶替。只要 Git 侧的姓名、邮箱、日期任意一项存在就会产出作者块，因此只有邮箱的提交会保留邮箱而不会丢失。

**发行版。** 取回后会本地按时间倒序排序，因为合并分页后上游顺序不可靠；无时间戳的条目排在最后。只有 GitHub 提供发布时间、发行版 URL 和草稿标记。Gitee 与 AtomGit 只有创建时间、没有 URL：其发行版页面无法用推导链接寻址（Gitee 对非浏览器客户端会 302 到源码归档），因此 SDK 省略该字段而不伪造。

**仓库标签。** 只读查询用 `getLabel`，修改定义用 `updateLabel`。`deleteLabel` 删除整个仓库中的标签定义，不是从单个 Issue 上摘除标签。Gitee 使用任务标签路由 `/labels/{name}`，不是 `project_labels`。AtomGit 按名称查询时会严格读取标签列表：只有读完整份有效列表且未匹配，才返回 `NOT_FOUND`；分页截断报 `PAGINATION_LIMIT`，页格式错误或条目名称不可用报 `PROVIDER_ERROR`。

[SDK 写入示例](./packages/git-forge/README.md#try-a-label-write)会新建一个临时标签，重命名后用新名称删除。SDK 只在 GitHub 上支持修改 `description`；对 Gitee 和 AtomGit，SDK 会在发请求前拒绝含该字段的更新。

如果只希望标签存在，不希望改动已有标签，请用 `ensureLabel`。它在完整列表中按名称匹配（不区分大小写），缺失才创建；列表截断或无效时不会写入。只有创建才需要 `color`。检查与创建不是原子操作，并发调用仍可能竞争。标签颜色统一为 `#rrggbb`；创建时只有 GitHub 会保存描述。即使标签已经存在，`ensureLabel` 仍按写操作处理。

**评论与事件。** 按评论所在的会话选择 Issue 或 PR 评论工具。GitHub 的普通 PR 对话评论使用 Issue 评论 API；Gitee 和 AtomGit 的 PR 评论有独立路径。这些工具不处理代码行评论或评审线程。`git_list_issue_events` 按从旧到新的顺序返回标签变更；`type: 'unknown'` 表示无法判断这次变更是添加还是移除。Gitee 与 AtomGit 的操作日志都只发一次请求。

### MCP 工具

npm 已发布的 `0.3.0` 提供 **39 个工具**；当前工作区提供 **40 个**，新增 `git_search_issues`（SDK 方法为 `GitClient.searchIssues`）。传入 `provider`、`owner`、`repo` 和普通关键词 `query`，例如 `缓存 timeout`；搜索包含已关闭的 Issue，不包含 PR。不支持自定义查询表达式。各平台匹配范围及分页限制见[提供商搜索契约](./docs/providers.md#repository-issue-search)。调用时在下表的名称前加 `git_`（例如 `git_get_label`）。SDK 的 `bulk` 和 `capabilities` 等库函数不计入工具数。

| 能力域                | git-forge 工具（省略前缀）                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issue 与标签事件（6） | `list_issues`、`search_issues`、`get_issue`、`create_issue`、`update_issue`、`list_issue_events`                                                      |
| Issue 评论（5）       | `list_issue_comments`、`get_issue_comment`、`create_issue_comment`、`update_issue_comment`、`delete_issue_comment`                                    |
| PR（5）               | `list_pull_requests`、`get_pull_request`、`create_pull_request`、`update_pull_request`、`merge_pull_request`                                          |
| PR 对话评论（5）      | `list_pull_request_comments`、`get_pull_request_comment`、`create_pull_request_comment`、`update_pull_request_comment`、`delete_pull_request_comment` |
| 仓库（5）             | `list_repositories`、`get_repository`、`create_repository`、`list_stargazers`、`get_file_contents`                                                    |
| 文件（3）             | `create_or_update_file`、`delete_file`、`push_files`                                                                                                  |
| 分支与提交（4）       | `list_branches`、`create_branch`、`list_commits`、`get_commit`                                                                                        |
| 发行版（1）           | `list_releases`                                                                                                                                       |
| 仓库标签（6）         | `list_labels`、`get_label`、`create_label`、`ensure_label`、`update_label`、`delete_label`                                                            |

上表列出的是 git-forge 的工具名，不是 [GitHub 官方 MCP 服务](https://github.com/github/github-mcp-server/blob/9a72d8d38fec18c207cd924b33aa0eb3e186252c/README.md)的工具别名。例如 `git_get_issue` 对应官方 `issue_read` 工具的 `get` 方法；两套服务的参数不一定相同。

`owner` 和 `repo` 各占一个路径段，不支持 `team/subgroup` 形式的嵌套 owner。单条评论的更新和删除会先核验归属；PR 评论详情缺少类型时，可同时传 `commentId` 和 `pullNumber` 核实成员身份。详见[身份核验、标签名称限制与写入回执](./docs/providers.md#identity-checks-and-write-confirmations)。

使用方通过菜单或拖拽更新工单状态时，可参阅 [Hub 对接指南、TS 示例与三平台矩阵](./docs/issue-updates.md)。关闭原因、进行中状态和完整标签目标均按平台能力处理。

## MCP 客户端接入

以下示例使用 npm 的 `latest` 标签，发新版本后无需修改配置，重启 MCP 服务即可使用新版。若要每次启动同一版本，把 `latest` 换成确切版本号。使用 Node 20 或更高版本附带的 `npx`；`--yes` 跳过安装确认，两个示例均以只读模式启动。

**Magpie**（资源库 → MCP 服务器 → 添加服务器）和 **Cursor**（用户 `~/.cursor/mcp.json` 或项目 `.cursor/mcp.json`）使用 `mcpServers`。**Claude Desktop**（Settings → Developer → Edit Config，即 `claude_desktop_config.json`）可沿用同一配置，省略 `type`，由 `command` 指定 stdio 启动方式。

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

**ZCode**（设置 → MCP，用户配置 `~/.zcode/cli/config.json`）使用 `mcp.servers`：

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

只在客户端的**私有设置**里填入要用的平台令牌，空字符串表示未配置。如果客户端从环境变量或密钥管理器注入令牌，请省略对应的空键，避免覆盖已注入的值。不要提交真实令牌，也不要假设 JSON 会自动展开 `$GITHUB_TOKEN` 或 `${GITHUB_TOKEN}`。除非确实需要写入，否则保留 `"GIT_FORGE_READONLY": "1"`。

与现有配置合并后重启服务。看到预期数量的工具只说明启动成功，**不代表令牌有效**。要验证仓库访问权限，用 `git_get_repository` 读取一个你有权访问的仓库，传入对应的 `provider`、`owner` 和 `repo`。如果返回 `AUTH_MISSING`，说明服务进程没有收到该平台的令牌。

**如果没有列出工具**，先检查启动命令和 stderr（stdout 仅承载 MCP 协议）：

- 如果 Windows GUI 不能直接启动 `npx`，改用 `"command": "cmd.exe"` 和 `"args": ["/d", "/c", "npx", "--yes", "@charles7c/git-forge-mcp@latest"]`。如果客户端的 `PATH` 中没有 Node 和 npm，使用下方的绝对路径方式。
- 如果 Magpie 显示「已退出 (4294963238)」（Windows 上的 `ENOENT`），请看 npm 调试日志。若缺少的是 `_npx/.../package.json`，说明 `npx` **已经启动**，但缓存中的安装不完整。保留原命令和令牌，在该服务的 `env` 中将 `npm_config_cache` 设为一个新的、可写的空目录（绝对路径），重新连接，让 `npx` 在那里安装。无需清空共享的 npm 缓存。
- 如果 npm 镜像尚未同步该版本，可在服务的 `env` 中添加 `"npm_config_registry": "https://registry.npmjs.org/"`。
- 离线使用时，按上文安装本地归档。在安装目录运行 `node -p "process.execPath"`，用得到的 Node 绝对路径作为 `command`；再运行 `node -p "require.resolve('@charles7c/git-forge-mcp/package.json')"`，将结果末尾的 `package.json` 换成 `dist/index.js`，以这个绝对路径作为 `args` 的唯一一项。

初始化 MCP 会话后，从客户端发出以下只读 JSON-RPC 请求。示例中的组织和仓库均为虚构名称，请替换为你有权读取的仓库。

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

成功时，将 `result.content[0].text` 解析为 Issue 数组：`number` 是字符串，`labels` 是标签名称列表。如果 `result.isError` 为真，则按错误文本读取，不要将其解析为数组。

## 分页、重试与错误

列表按页序合并并去重，默认 `maxPages` 为 10（每页请求 100 条），可调小以控制读取量。Gitee 的 open/closed Issue 查询分别对两个原生状态分页。AtomGit 的 closed PR 查询分别读取 `closed`、`merged`、`locked`，每种状态最多 `maxPages` 页，最后按 PR 编号去重。读取遇限流、传输错误或可重试服务端错误时，首次请求后最多重试三次。没有服务端提示时，读取使用带全抖动的指数退避。有效的 `Retry-After`（秒数或 HTTP 日期）指定下次请求的最早时间；所需等待超过 `retry.maxRetryAfterMs`（默认 60 秒）时，SDK 直接返回原错误，不再重试。仅当 GitHub 返回限流响应且剩余配额为零时，才用配额重置时间作为后备提示。默认不重试写请求。用 `git.bulk(items, run, { concurrency: 4 })` 执行多项独立调用，结果保留输入顺序与下标；逐项检查 `{ ok, value }` 或 `{ ok, error }`，成功项不回滚。

为 SDK 的 `git.listIssues` 传入 `requireComplete: true` 后，成功时仍返回数组；达到 `maxPages` 且仍有下一页迹象时，抛出不可自动重试的 `PAGINATION_LIMIT`。Gitee 分流查询中，任一流截断均会失败。识别到末页响应头时正常结束；没有可用提示的满页会在预算允许时探查下一页。该选项检测的是预算截断，不保证跨页快照一致，也无法补足平台未提供的分页信号。不开启该选项时仍返回预算内已读取的数据，MCP 保持此默认行为。两种模式遇到无效的 Issue 列表响应均抛出 `PROVIDER_ERROR`，不会返回空数组或部分数组。

| `GitForgeError.code`      | 处理建议                                                              |
| ------------------------- | --------------------------------------------------------------------- |
| `INVALID_ARGUMENT`        | 检查必填字段、编号、文件操作与过滤条件。                              |
| `READONLY_BLOCKED`        | 写操作已被本地拒绝；确有写入需求时再调整只读设置。                    |
| `AUTH_MISSING`            | 配置对应平台的令牌，重启 MCP 进程。                                   |
| `AUTH_INVALID`            | 检查令牌有效期、授权范围及仓库权限。                                  |
| `UNSUPPORTED_ON_PROVIDER` | 查看 `capability`；不要假设过滤或操作已执行。                         |
| `NOT_FOUND`               | 检查资源、ref 及令牌是否可见。                                        |
| `RATE_LIMITED`            | 降低并发，等待配额恢复。                                              |
| `NETWORK_ERROR`           | 检查网络、DNS、TLS 与超时设置。                                       |
| `PROVIDER_ERROR`          | 如有 `status` 或 `requestId`，据此定位后再决定是否重试。              |
| `PAGINATION_LIMIT`        | 列表可能不完整；接口允许时可提高 `maxPages`，不要据此判断资源不存在。 |

SDK 的 `error.toJSON()` 提供 `code`、`message`、`retryable`，并在可知时附 `provider`、`status`、`requestId`、`capability`。MCP 的 SDK 错误返回 `isError: true`。离线契约测试覆盖平台适配逻辑；本地 HTTP/stdio 测试覆盖传输，**不能证明当前托管平台行为或账号权限**。

[平台差异与规范来源](./docs/providers.md) · [架构](./docs/architecture.md) · [贡献与开发检查](./CONTRIBUTING.md) · [变更记录](./CHANGELOG.md) · [MIT 许可证](./LICENSE)
