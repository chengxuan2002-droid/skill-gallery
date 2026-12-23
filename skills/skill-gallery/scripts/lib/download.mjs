import fs from 'node:fs/promises';
import path from 'node:path';

import {
  GalleryError,
  LIMITS,
  isNonEmptyString,
  sha256Hex,
  sourceSummary,
  validateSlug,
} from './common.mjs';
import { fetchSiteBuffer, loadSkillDetail } from './site.mjs';

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function downloadSkill({ slug, out, replace = false }) {
  validateSlug(slug);
  if (!isNonEmptyString(out)) throw new GalleryError('E_USAGE', 'download 需要 --out <dir>');
  const loaded = await loadSkillDetail(slug);
  const { detail, kind, warnings } = loaded;
  const buffer = await fetchSiteBuffer(detail.download_url, {
    maxBytes: LIMITS.maxDownloadBytes,
  });
  if (Number.isInteger(detail.download_size) && buffer.length !== detail.download_size) {
    throw new GalleryError('E_INTEGRITY', '下载大小与详情不一致', { path: 'download_size' });
  }
  const actual = sha256Hex(buffer);
  if (actual !== detail.download_sha256) {
    throw new GalleryError('E_INTEGRITY', '下载 SHA-256 校验失败', { path: 'download_sha256' });
  }
  const root = path.resolve(out);
  const target = path.join(root, detail.download_name);
  let existing = null;
  let temporary = null;
  let backup = null;
  try {
    existing = await lstatOrNull(target);
    if (existing && !replace) {
      throw new GalleryError('E_CONFLICT', '目标文件已存在；确认覆盖后使用 --replace', {
        path: target,
      });
    }
    if (existing && !existing.isFile()) {
      throw new GalleryError('E_CONFLICT', '目标不是可覆盖的普通文件', { path: target });
    }
    await fs.mkdir(root, { recursive: true });
    temporary = path.join(root, `.skill-gallery-dl-${Date.now()}-${process.pid}`);
    await fs.writeFile(temporary, buffer);
    if (existing) {
      backup = `${temporary}.bak`;
      await fs.rename(target, backup);
    }
    try {
      await fs.rename(temporary, target);
      temporary = null;
    } catch (error) {
      if (backup) await fs.rename(backup, target).catch(() => {});
      backup = null;
      throw error;
    }
    if (backup) {
      await fs.rm(backup, { force: true }).catch(() => {});
      backup = null;
    }
  } catch (error) {
    if (error instanceof GalleryError) throw error;
    throw new GalleryError('E_PATH', '写入下载文件失败', {
      path: target,
      extra: { fs_code: error.code ?? null },
    });
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    if (backup) await fs.rename(backup, target).catch(() => {});
  }
  return {
    status: 'downloaded',
    slug,
    kind,
    path: target,
    sha256: actual,
    size: buffer.length,
    replaced: Boolean(existing),
    source: sourceSummary(detail),
    warnings,
  };
}
