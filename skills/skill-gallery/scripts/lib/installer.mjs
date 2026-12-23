import fs from 'node:fs/promises';
import path from 'node:path';

import {
  GalleryError,
  LIMITS,
  isNonEmptyString,
  normalizeRelativePath,
  sha256Hex,
  sourceSummary,
  validateSha256,
  validateSlug,
} from './common.mjs';
import { fetchSiteBuffer, loadSkillDetail, resolveSiteUrl } from './site.mjs';

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function prepareDirectoryPlan(detail) {
  if (detail.files.length === 0 || detail.files.length > LIMITS.maxFiles) {
    throw new GalleryError('E_INTEGRITY', '文件清单数量不合法', { path: 'files' });
  }
  const files = detail.files.map((file) => {
    if (!file || typeof file !== 'object') {
      throw new GalleryError('E_SCHEMA', '文件清单项不合法', { path: 'files' });
    }
    const normalized = normalizeRelativePath(file.path);
    validateSha256(file.sha256, normalized.path);
    if (!Number.isInteger(file.size) || file.size < 0) {
      throw new GalleryError('E_SCHEMA', '文件大小不合法', { path: normalized.path });
    }
    if (!isNonEmptyString(file.url)) {
      throw new GalleryError('E_SCHEMA', '文件缺少下载地址', { path: normalized.path });
    }
    resolveSiteUrl(file.url);
    return {
      path: normalized.path,
      segments: normalized.segments,
      sha256: file.sha256,
      size: file.size,
      url: file.url,
      executable: Boolean(file.executable),
    };
  });
  const filePaths = new Set();
  let totalBytes = 0;
  for (const file of files) {
    if (filePaths.has(file.path)) {
      throw new GalleryError('E_PATH', '文件清单包含重复路径', { path: file.path });
    }
    filePaths.add(file.path);
    totalBytes += file.size;
  }
  if (totalBytes > LIMITS.maxTotalBytes) {
    throw new GalleryError('E_INTEGRITY', 'Skill 总大小超过允许范围');
  }
  for (const file of files) {
    let prefix = '';
    for (let index = 0; index < file.segments.length - 1; index++) {
      prefix = prefix ? `${prefix}/${file.segments[index]}` : file.segments[index];
      if (filePaths.has(prefix)) {
        throw new GalleryError('E_PATH', '文件与目录路径冲突', { path: file.path });
      }
    }
  }
  const directoryPaths = new Set();
  const directories = [];
  const rawDirectories = Array.isArray(detail.directories) ? detail.directories : [];
  for (const raw of rawDirectories) {
    const normalized = normalizeRelativePath(raw);
    if (directoryPaths.has(normalized.path)) continue;
    let cursor = '';
    for (const segment of normalized.segments) {
      cursor = cursor ? `${cursor}/${segment}` : segment;
      if (filePaths.has(cursor)) {
        throw new GalleryError('E_PATH', '目录与文件路径冲突', { path: normalized.path });
      }
    }
    directoryPaths.add(normalized.path);
    directories.push(normalized);
  }
  if (!filePaths.has('SKILL.md')) {
    throw new GalleryError('E_SCHEMA', '目录型 Skill 缺少 SKILL.md', { path: 'SKILL.md' });
  }
  return { files, directories, totalBytes };
}

async function writeStagedFile(stageRoot, segments, buffer, executable) {
  const root = path.resolve(stageRoot);
  const target = path.resolve(root, ...segments);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new GalleryError('E_PATH', '写入路径越界', { path: segments.join('/') });
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer);
  if (executable) await fs.chmod(target, 0o755).catch(() => {});
}

async function buildDirectory(stageDir, detail, plan) {
  for (const file of plan.files) {
    const buffer = await fetchSiteBuffer(file.url, { maxBytes: file.size });
    if (buffer.length !== file.size) {
      throw new GalleryError('E_INTEGRITY', '文件大小与清单不一致', { path: file.path });
    }
    const actual = sha256Hex(buffer);
    if (actual !== file.sha256) {
      throw new GalleryError('E_INTEGRITY', '文件 SHA-256 校验失败', { path: file.path });
    }
    await writeStagedFile(stageDir, file.segments, buffer, file.executable);
  }
  for (const directory of plan.directories) {
    const root = path.resolve(stageDir);
    const target = path.resolve(root, ...directory.segments);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new GalleryError('E_PATH', '目录路径越界', { path: directory.path });
    }
    await fs.mkdir(target, { recursive: true });
  }
  return {
    installed_files: plan.files.map((file) => file.path).sort(),
    file_count: plan.files.length,
    total_bytes: plan.totalBytes,
    digest: detail.digest ?? null,
  };
}

async function buildSingle(stageDir, detail) {
  if (detail.files.length === 1 && isNonEmptyString(detail.files[0]?.sha256)) {
    if (detail.files[0].sha256 !== detail.download_sha256) {
      throw new GalleryError('E_SCHEMA', '详情中的摘要不一致', { path: 'files' });
    }
  }
  const maxBytes = Number.isInteger(detail.download_size)
    ? detail.download_size
    : LIMITS.maxDownloadBytes;
  const buffer = await fetchSiteBuffer(detail.download_url, { maxBytes });
  if (Number.isInteger(detail.download_size) && buffer.length !== detail.download_size) {
    throw new GalleryError('E_INTEGRITY', '下载大小与详情不一致', { path: 'download_size' });
  }
  const actual = sha256Hex(buffer);
  if (actual !== detail.download_sha256) {
    throw new GalleryError('E_INTEGRITY', '下载 SHA-256 校验失败', { path: 'download_sha256' });
  }
  await writeStagedFile(stageDir, [detail.download_name], buffer, false);
  const installedFiles = [detail.download_name];
  if (detail.download_name.toLowerCase() !== 'skill.md') {
    await writeStagedFile(stageDir, ['SKILL.md'], buffer, false);
    installedFiles.push('SKILL.md');
  }
  return {
    installed_files: installedFiles,
    file_count: installedFiles.length,
    total_bytes: buffer.length,
    sha256: actual,
    size: buffer.length,
  };
}

async function swapIntoPlace(skillsDir, slug, replace, build) {
  const root = path.resolve(skillsDir);
  const target = path.join(root, slug);
  try {
    const existing = await lstatOrNull(target);
    if (existing && !replace) {
      throw new GalleryError('E_CONFLICT', '目标已存在；确认替换后使用 --replace', {
        path: target,
      });
    }
    if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
      throw new GalleryError('E_CONFLICT', '目标不是可替换的普通目录', { path: target });
    }
    await fs.mkdir(root, { recursive: true });
    const stageRoot = await fs.mkdtemp(path.join(root, '.skill-gallery-stage-'));
    const stageDir = path.join(stageRoot, slug);
    let backup = null;
    try {
      await fs.mkdir(stageDir, { recursive: true });
      const data = await build(stageDir);
      if (existing) {
        backup = path.join(root, `.skill-gallery-backup-${Date.now()}-${process.pid}`);
        await fs.rename(target, backup);
      }
      try {
        await fs.rename(stageDir, target);
      } catch (error) {
        if (backup) await fs.rename(backup, target).catch(() => {});
        backup = null;
        throw error;
      }
      if (backup) {
        await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
        backup = null;
      }
      return { target, replaced: Boolean(existing), data };
    } finally {
      if (backup) await fs.rename(backup, target).catch(() => {});
      await fs.rm(stageRoot, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error) {
    if (error instanceof GalleryError) throw error;
    throw new GalleryError('E_PATH', '写入目标目录失败', {
      path: target,
      extra: { fs_code: error.code ?? null },
    });
  }
}

export async function installSkill({ slug, to, replace = false, acceptUnverified = false }) {
  validateSlug(slug);
  if (!isNonEmptyString(to)) throw new GalleryError('E_USAGE', 'install 需要 --to <skills-dir>');
  const loaded = await loadSkillDetail(slug);
  if (loaded.warnings.length > 0 && !acceptUnverified) {
    throw new GalleryError('E_CONFIRM', '该 Skill 的许可或来源不明确，确认后才能安装', {
      extra: { warnings: loaded.warnings },
    });
  }
  const { detail, kind, warnings } = loaded;
  const plan = kind === 'directory' ? prepareDirectoryPlan(detail) : null;
  const swapped = await swapIntoPlace(to, slug, replace, (stageDir) =>
    kind === 'directory' ? buildDirectory(stageDir, detail, plan) : buildSingle(stageDir, detail),
  );
  return {
    status: 'installed',
    slug,
    kind,
    path: swapped.target,
    replaced: swapped.replaced,
    ...swapped.data,
    source: sourceSummary(detail),
    warnings,
  };
}
