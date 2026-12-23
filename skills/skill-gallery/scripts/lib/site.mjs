import { GalleryError, LIMITS, SITE_BASE, isNonEmptyString, validateSha256, validateSlug } from './common.mjs';

function baseUrl() {
  const raw = process.env.SKILL_GALLERY_BASE_URL;
  if (!raw || raw.trim() === '') return new URL(SITE_BASE);
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new GalleryError('E_USAGE', 'SKILL_GALLERY_BASE_URL 不是合法地址');
  }
  const host = url.hostname.toLowerCase();
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new GalleryError('E_USAGE', '站点地址必须是 HTTPS（本机测试只能用回环 HTTP）');
  }
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  url.search = '';
  url.hash = '';
  return url;
}

export function resolveSiteUrl(relativePath, base = baseUrl()) {
  if (
    typeof relativePath !== 'string' ||
    relativePath.trim() === '' ||
    relativePath.includes('\\') ||
    /[\0\r\n]/.test(relativePath)
  ) {
    throw new GalleryError('E_PATH', '站点地址不合法', {
      path: typeof relativePath === 'string' ? relativePath : null,
    });
  }
  let url;
  try {
    url = new URL(relativePath, base);
  } catch {
    throw new GalleryError('E_PATH', '站点地址不合法', { path: relativePath });
  }
  if (url.protocol !== base.protocol || url.origin !== base.origin || url.search || url.hash) {
    throw new GalleryError('E_PATH', '地址不在 Skill Gallery 站点允许范围内', {
      path: relativePath,
    });
  }
  if (!url.pathname.startsWith(base.pathname)) {
    throw new GalleryError('E_PATH', '地址不在 Skill Gallery 站点允许范围内', {
      path: relativePath,
    });
  }
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    throw new GalleryError('E_PATH', '地址编码不合法', { path: relativePath });
  }
  if (decoded.split('/').some((segment) => segment === '..' || segment === '.')) {
    throw new GalleryError('E_PATH', '地址包含越界路径', { path: relativePath });
  }
  return url;
}

async function requestOnce(url, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'application/json, application/octet-stream, */*' },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (response.body) await response.body.cancel().catch(() => {});
      if (!location) throw new GalleryError('E_NETWORK', '站点返回了缺少目标的跳转');
      return { redirect: location };
    }
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      if (response.status === 404) {
        throw new GalleryError('E_NOT_FOUND', '站点内容不存在（HTTP 404）');
      }
      throw new GalleryError('E_NETWORK', `站点请求失败（HTTP ${response.status}）`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new GalleryError('E_INTEGRITY', '下载内容超过允许大小');
    }
    return { buffer };
  } catch (error) {
    if (error instanceof GalleryError) throw error;
    throw new GalleryError('E_NETWORK', `请求站点失败：${url.pathname}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSiteBuffer(
  relativePath,
  { maxBytes = LIMITS.maxDownloadBytes, base = baseUrl() } = {},
) {
  let current = resolveSiteUrl(relativePath, base);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const result = await requestOnce(current, maxBytes);
    if (result.buffer) return result.buffer;
    current = resolveSiteUrl(result.redirect, base);
  }
  throw new GalleryError('E_NETWORK', '站点跳转次数过多');
}

export async function fetchSiteJson(relativePath, maxBytes) {
  const buffer = await fetchSiteBuffer(relativePath, { maxBytes });
  let value;
  try {
    value = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new GalleryError('E_SCHEMA', '站点返回的 JSON 无法解析', { path: relativePath });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GalleryError('E_SCHEMA', '站点 JSON 结构不合法', { path: relativePath });
  }
  return value;
}

export function trustWarnings(detail) {
  const warnings = [];
  if (!isNonEmptyString(detail.license)) {
    warnings.push({
      code: 'W_LICENSE_MISSING',
      message: '该 Skill 未标注许可，安装或使用前请向用户确认。',
    });
  }
  const sourceType = isNonEmptyString(detail.source_type) ? detail.source_type : null;
  const repository = isNonEmptyString(detail.repository_url) ? detail.repository_url : null;
  if (!sourceType && !repository) {
    warnings.push({
      code: 'W_SOURCE_UNCLEAR',
      message: '该 Skill 来源信息不明确，安装前请向用户确认。',
    });
  }
  return warnings;
}

function validateDetail(detail, slug) {
  if (detail.slug !== slug) {
    throw new GalleryError('E_SCHEMA', '详情 slug 与请求不一致', { path: `details/${slug}.json` });
  }
  if (!Array.isArray(detail.files)) {
    throw new GalleryError('E_SCHEMA', '详情缺少文件清单', { path: `details/${slug}.json` });
  }
  const name = detail.download_name;
  if (!isNonEmptyString(name) || /[\\/\0\r\n]/.test(name) || name === '.' || name === '..') {
    throw new GalleryError('E_SCHEMA', '下载文件名不合法', { path: 'download_name' });
  }
  if (!isNonEmptyString(detail.download_url)) {
    throw new GalleryError('E_SCHEMA', '详情缺少下载地址', { path: 'download_url' });
  }
  validateSha256(detail.download_sha256, 'download_sha256');
  return name.toLowerCase().endsWith('.zip') ? 'directory' : 'single';
}

export async function loadSkillDetail(slug) {
  validateSlug(slug);
  const detail = await fetchSiteJson(`details/${slug}.json`, LIMITS.maxDetailBytes);
  const kind = validateDetail(detail, slug);
  return { detail, kind, warnings: trustWarnings(detail) };
}

function summaryFrom(detail, kind) {
  const totalBytes = detail.files
    .map((file) => (Number.isInteger(file?.size) && file.size >= 0 ? file.size : 0))
    .reduce((sum, size) => sum + size, 0);
  return {
    slug: detail.slug,
    display_name: isNonEmptyString(detail.display_name) ? detail.display_name : detail.slug,
    description: isNonEmptyString(detail.description) ? detail.description : null,
    kind,
    author: detail.author ?? null,
    license: detail.license ?? null,
    source_type: detail.source_type ?? null,
    repository_url: detail.repository_url ?? null,
    homepage_url: detail.homepage_url ?? null,
    declared_version: detail.declared_version ?? null,
    created_at: detail.created_at ?? null,
    updated_at: detail.updated_at ?? null,
    tags: Array.isArray(detail.tags) ? detail.tags.filter(isNonEmptyString) : [],
    platforms: Array.isArray(detail.platforms) ? detail.platforms.filter(isNonEmptyString) : [],
    digest: detail.digest ?? null,
    raw_url: detail.raw_url ?? null,
    download_url: detail.download_url,
    download_name: detail.download_name,
    download_sha256: detail.download_sha256,
    download_size: Number.isInteger(detail.download_size) ? detail.download_size : null,
    file_count: detail.files.length,
    total_bytes: totalBytes,
  };
}

export async function getSkillInfo(slug) {
  const loaded = await loadSkillDetail(slug);
  return { skill: summaryFrom(loaded.detail, loaded.kind), warnings: loaded.warnings };
}
