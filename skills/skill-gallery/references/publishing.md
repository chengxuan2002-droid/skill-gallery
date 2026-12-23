# 上传到 Skill Gallery

站点是只读静态图库，上传没有网页接口。发布只能由具有 `chengxuan2002-droid/skill-gallery` 写权限的管理员或授权 Agent 通过仓库完成：包装脚本调用仓库现有的 `scripts/skill-cli.js`，由它校验、提交并推送，随后 GitHub Actions 构建和部署。

## 元数据（`catalog/<slug>.json`）

新增必须提供完整 JSON。上传包装脚本的预览会调用仓库校验器，字段格式与限制以仓库 `scripts/lib/catalog-schema.js` 为准。

| 字段 | 要求 | 说明 |
|---|---|---|
| `schemaVersion` | 必填，固定 `1` | 记录版本 |
| `slug` | 必填 | 小写字母、数字、连字符，最长 64；也是 URL 与安装目录名 |
| `display_name` | 必填，非空 | 展示名称 |
| `description` | 必填，非空 | 摘要 |
| `content_path` | 必填 | 单文件 `skills/<slug>.md`；目录型 `skills/<slug>/SKILL.md` |
| `tags` / `platforms` | 可选数组 | 标签与平台（如 `claude-code`、`codex`、`generic`） |
| `source_type` | 可选 | 例如 `github`、`self-built`、`marketplace` |
| `repository_url` / `homepage_url` | 可选 | 仅允许无凭证的 http/https 地址 |
| `author` / `license` / `declared_version` | 可选 | 不要编造；缺失会在预览中产生警告 |
| `usage` / `notes` | 可选字符串 | 用法说明与备注 |
| `created_at` / `updated_at` | 可选日期 | `YYYY-MM-DD` |
| `allowed_dot_paths` | 可选数组 | 仅当原件包含需要放行的点文件时使用 |
| `source_tracking` | 可选对象或 `null` | 已有自动来源跟踪时不要手工覆盖；手动更新可能被后续自动同步替换 |

目录型 `content_path` 对应上传目录内必须包含 `SKILL.md`；单文件对应上传单个 Markdown 文件。原件的体积、文件数、密钥/凭证扫描与路径限制由仓库 `skill-cli` 统一校验。

## 检查仓库

- 支持 `--repo <dir>`、环境变量 `SKILL_GALLERY_REPO`、当前目录、默认缓存 `~/.cache/skill-gallery/repo`（按顺序查找）。
- 仓库必须是 `skill-gallery` checkout，且 `origin` 指向官方仓库（HTTPS 或 SSH 别名均可）；指向 fork/其他远端会被拒绝。本地文件系统远端仅用于隔离测试/POC。
- 需要已安装依赖（`node_modules` 存在），否则先在仓库运行 `npm ci --ignore-scripts`。
- 没有 checkout 时，先征得用户同意再运行：
  ```text
  node scripts/gallery.mjs setup [--repo <dir>]
  ```
  它会用 `gh repo clone chengxuan2002-droid/skill-gallery` 克隆官方仓库并执行 `npm ci --ignore-scripts --no-audit --no-fund`。仓库当前要求 Node 26.3；`node_warning` 非空时先切换 Node，不要继续发布。

## 预览与执行

### 预览（不写入远端）

```text
node scripts/gallery.mjs publish <skill-path> [--meta <meta.json>] [--slug <slug>] [--repo <repo>]
```

包装脚本会：
1. 读取远端 `origin` 最新基线，检查 `catalog/<slug>.json` 是否存在；
2. 新增且提供了 `--meta` 时调用 `skill-cli preview <path> --meta <meta>` 校验候选；
3. 已存在且未提供 `--meta` 时，用远端当前记录作为临时元数据执行同样的只读校验，确认元数据保留后内容是否合法；
4. 返回：

```json
{
  "status": "previewed",
  "mode": "add",
  "slug": "my-skill",
  "content_revision": "<digest>",
  "content_status": "previewed",
  "deploy_status": "pending",
  "expected_revision": null,
  "metadata_preserved": false,
  "would_write": false,
  "repo": "<path>",
  "branch": "main",
  "warnings": [],
  "errors": []
}
```

`mode` 为 `replace` 时 `expected_revision` 是当前远端 `main` 提交。`warnings` 可能包含缺许可、来源不明或 `source_tracking` 提示，应用前向用户展示。

校验失败时，脚本原样输出仓库 `skill-cli` 的 JSON 与退出码（例如 `E_SCHEMA`、`E_SECRET`、`E_PATH` 等）。

### 新增（用户确认后）

```text
node scripts/gallery.mjs publish <skill-path> --meta <meta.json> --apply [--wait]
```

仅在远端不存在该 slug 时执行 `add --publish`。如果预览后远端已出现同 slug，仓库返回冲突（`E_CONFLICT`），不会静默覆盖。

### 替换（用户确认后）

```text
node scripts/gallery.mjs publish <skill-path> [--meta <meta.json>] --slug <slug> --expected-revision <预览返回的 expected_revision> --apply --replace [--wait]
```

- 必须显式加 `--replace` 并携带预览返回的 40 位 `expected_revision`；缺少时分别返回 `E_CONFLICT` 或 `E_USAGE`。这是为了防止把“新增”误变成“覆盖”，也防止覆盖预览之后别人对远端的新提交。
- 包装脚本在 apply 时重新读取远端 `main` 并与 `--expected-revision` 比较；不一致立即返回冲突（退出码 `4`），不调用仓库写入，重新预览即可。比较通过后才调用 `replace ... --expected-revision <sha> --publish`；如果读取后远端继续前进，仓库自身还会再次返回冲突且不覆盖。
- 不传 `--meta` 时保留现有站内元数据；传入时整体替换记录，必须确认没有意外丢掉 `source_tracking` 等字段。
- 注意：仓库的 `skill-cli replace` 实际会直接推送，即使未带 `--publish`。因此不要直接调用它做预览；只通过本包装脚本在用户确认后执行。

## 状态与退出码

`--apply` 阶段原样透传仓库输出和退出码：

| 退出码 | 含义 |
|---|---|
| `0` | `noop`、`submitted`、`pending` 或 `published`（按 JSON 状态区分） |
| `2` | 参数、元数据、路径或凭证扫描失败 |
| `3` | 未授权或无写权限 |
| `4` | 冲突（远端变化、基线不匹配、非 fast-forward） |
| `5` | 来源读取失败 |
| `6` | 构建或产物校验失败 |
| `7` | 部署失败 |
| `8` | `--wait` 等待超时，保留 `run_url` |

字段语义：
- `commit_sha` / `run_url`：提交与 Actions 运行；无等待或尚未发现运行时可能为空。
- `content_status`：构建状态；`deploy_status`：部署状态。
- `published` 才表示部署成功；`submitted`、`built`、`pending` 都不等于已上线。
- `superseded` 表示部署被更新的运行取代；`failed` 时旧站仍可访问。
- 公开详情链接：`https://chengxuan2002-droid.github.io/skill-gallery/#/skill/<slug>`。

`--wait` 可能等待较长时间；仓库默认等待上限约 15 分钟，另有运行发现等待。超时返回 `8` 且不表示失败，报告 `pending` 与 `run_url`，让用户稍后查询运行即可。
