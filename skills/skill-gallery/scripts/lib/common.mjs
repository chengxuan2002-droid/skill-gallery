import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const SITE_BASE = 'https://chengxuan2002-droid.github.io/skill-gallery/';

export const LIMITS = {
  maxFiles: 500,
  maxTotalBytes: 20 * 1024 * 1024,
  maxDownloadBytes: 32 * 1024 * 1024,
  maxIndexBytes: 64 * 1024 * 1024,
  maxDetailBytes: 16 * 1024 * 1024,
};

const EXIT_CODES = {
  E_USAGE: 2,
  E_SCHEMA: 2,
  E_PATH: 2,
  E_CONFIRM: 3,
  E_CONFLICT: 4,
  E_NETWORK: 5,
  E_NOT_FOUND: 5,
  E_INTEGRITY: 5,
  E_REPO: 6,
  E_CLI: 6,
};

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

export class GalleryError extends Error {
  constructor(code, message, { path: targetPath = null, extra = {}, exitCode = null } = {}) {
    super(message);
    this.name = 'GalleryError';
    this.code = code;
    this.path = targetPath;
    this.exitCode = exitCode ?? EXIT_CODES[code] ?? 1;
    this.extra = extra;
  }
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function validateSlug(slug) {
  if (typeof slug !== 'string' || slug.length > 64 || !SLUG_PATTERN.test(slug)) {
    throw new GalleryError('E_USAGE', 'slug 不合法（小写字母、数字和连字符，最长 64）', {
      path: typeof slug === 'string' ? slug : null,
    });
  }
}

export function validateSha256(value, targetPath = null) {
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
    throw new GalleryError('E_SCHEMA', 'SHA-256 摘要格式不合法', { path: targetPath });
  }
}

export function normalizeRelativePath(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\\') ||
    /[\0-\x1f\x7f]/.test(value) ||
    value.startsWith('/') ||
    /^[A-Za-z]:/.test(value)
  ) {
    throw new GalleryError('E_PATH', 'Skill 文件路径不合法', {
      path: typeof value === 'string' ? value : null,
    });
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new GalleryError('E_PATH', 'Skill 文件路径包含越界片段', { path: value });
  }
  return { path: segments.join('/'), segments };
}

export function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function resolveUserPath(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GalleryError('E_USAGE', '路径参数不能为空');
  }
  let expanded = value;
  if (value === '~') expanded = os.homedir();
  else if (value.startsWith('~/') || value.startsWith('~\\')) {
    expanded = path.join(os.homedir(), value.slice(2));
  }
  return path.resolve(expanded);
}

export function sourceSummary(detail) {
  return {
    author: detail.author ?? null,
    license: detail.license ?? null,
    source_type: detail.source_type ?? null,
    repository_url: detail.repository_url ?? null,
    updated_at: detail.updated_at ?? null,
    declared_version: detail.declared_version ?? null,
  };
}
