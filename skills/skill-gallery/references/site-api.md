# Skill Gallery 站点接口

固定站点根地址：`https://chengxuan2002-droid.github.io/skill-gallery/`，资源前缀为 `/skill-gallery/`。

## 公开数据入口

| 路径 | 内容 |
|---|---|
| `assets/search-index.json` | `schemaVersion`、`contentRevision`、`skills[]`；每项包含 slug、名称、描述、标签、平台、作者、许可和 `content_text` 搜索投影 |
| `details/<slug>.json` | 详情；包含 `files[]`、`directories`、`download_url`、`download_name`、`download_sha256`、`download_size`、`digest`、来源与许可 |
| `files[].url` | 每个原件的下载地址（`skills/<slug>/<sha256>.bin`） |
| `download_url` | 目录型为 `downloads/<slug>.zip`；单文件为原件地址 |

`content_text` 只是搜索投影，可能省略代码块或表格，不能用来还原原件。

## 脚本的校验规则

- 只使用 JSON，不解析页面 HTML；所有地址必须解析到当前站点根路径内，拒绝跨站、查询参数、片段和越界路径，重定向也按同样规则校验。
- 目录型安装（`--to`）按 `files[]` 逐个下载原件，校验每项 `size` 与 `sha256`（同时受 500 个文件 / 20 MiB 上限约束），再在暂存目录还原文件树与空目录；不依赖 ZIP 解压，因此不会触发压缩包路径穿越。
- 单文件安装校验 `download_sha256` 与 `download_size`，写入 `<slug>/<download_name>`，若名称不是 `SKILL.md` 再复制一份 `SKILL.md`。
- `download` 只保存官方单文件或官方 ZIP，并校验 `download_sha256`。
- 文件路径统一按 POSIX 相对路径处理：拒绝反斜杠、盘符、绝对路径、空段、`.` 与 `..`。
- 目标已存在时默认拒绝；`--replace` 才整目录/整文件替换，并先写暂存区、失败回滚。

## 信任提示

`info` 与安装结果中的 `warnings`：

- `W_LICENSE_MISSING`：`license` 为空；安装脚本要求 `--accept-unverified`，Agent 必须先向用户展示并取得同意。
- `W_SOURCE_UNCLEAR`：`source_type` 与 `repository_url` 都为空。

## 常用命令

```text
node scripts/gallery.mjs search <query...> [--limit N]
node scripts/gallery.mjs info <slug>
node scripts/gallery.mjs download <slug> --out <dir> [--replace]
node scripts/gallery.mjs install <slug> --to <skills-dir> [--replace] [--accept-unverified]
```

仅用于隔离测试时，可通过环境变量 `SKILL_GALLERY_BASE_URL` 指向回环地址（`http://127.0.0.1:<port>/`）模拟站点；其他非 HTTPS 地址会被拒绝。正常使用不要设置该变量。
