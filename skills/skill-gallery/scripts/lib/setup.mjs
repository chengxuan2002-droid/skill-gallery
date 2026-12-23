import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { GalleryError, resolveUserPath } from './common.mjs';
import { defaultCacheRepo, isGalleryRepo, verifyOrigin } from './repo.mjs';

const OFFICIAL_REPO = 'chengxuan2002-droid/skill-gallery';

function run(command, args, { cwd, timeout = 120_000, shell = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    shell,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    return { code: null, stdout: '', stderr: '', errorCode: result.error.code ?? 'SPAWN' };
  }
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function parseVersion(value) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareVersion(left, right) {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

function satisfiesRange(version, range) {
  const current = parseVersion(version);
  if (!current || typeof range !== 'string') return true;
  for (const token of range.trim().split(/\s+/)) {
    if (token.startsWith('>=')) {
      const target = parseVersion(token.slice(2));
      if (!target) return true;
      if (compareVersion(current, target) < 0) return false;
    } else if (token.startsWith('<')) {
      const target = parseVersion(token.slice(1));
      if (!target) return true;
      if (compareVersion(current, target) >= 0) return false;
    }
  }
  return true;
}

function checkGhAuthenticated(gh) {
  const result = run(gh, ['auth', 'status'], { timeout: 30_000 });
  return result.errorCode ? null : result.code === 0;
}

function nodeEngineWarning(target) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
    const range = pkg.engines?.node;
    if (range && !satisfiesRange(process.version, range)) {
      return `当前 Node ${process.version} 不满足仓库要求 ${range}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function setupRepo({ repo: repoArg = null } = {}) {
  const target = resolveUserPath(repoArg || defaultCacheRepo());
  if (fs.existsSync(target)) {
    let entries = [];
    try {
      entries = fs.readdirSync(target);
    } catch {
      throw new GalleryError('E_REPO', '目标路径无法读取', { path: target });
    }
    if (entries.length > 0) {
      if (isGalleryRepo(target) && fs.existsSync(path.join(target, 'node_modules'))) {
        verifyOrigin(target);
        return {
          status: 'existing',
          repo: target,
          node: process.version,
          node_warning: nodeEngineWarning(target),
          gh_authenticated: checkGhAuthenticated(process.platform === 'win32' ? 'gh.exe' : 'gh'),
        };
      }
      throw new GalleryError('E_REPO', '目标目录已存在且不是可用的 skill-gallery checkout', {
        path: target,
      });
    }
  }
  const gh = process.platform === 'win32' ? 'gh.exe' : 'gh';
  const versionCheck = run(gh, ['--version'], { timeout: 30_000 });
  if (versionCheck.errorCode || versionCheck.code !== 0) {
    throw new GalleryError('E_REPO', '未找到可用的 gh CLI');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const clone = run(gh, ['repo', 'clone', OFFICIAL_REPO, target], { timeout: 300_000 });
  if (clone.errorCode || clone.code !== 0) {
    throw new GalleryError('E_REPO', '克隆官方仓库失败；请检查网络与 gh 登录状态', {
      path: target,
    });
  }
  verifyOrigin(target);
  const ghAuthenticated = checkGhAuthenticated(gh);
  const nodeWarning = nodeEngineWarning(target);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const install = run(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: target,
    timeout: 600_000,
    shell: process.platform === 'win32',
  });
  if (install.errorCode || install.code !== 0) {
    throw new GalleryError('E_REPO', '仓库依赖安装失败；请在仓库内执行 npm ci --ignore-scripts', {
      path: target,
    });
  }
  return {
    status: 'provisioned',
    repo: target,
    node: process.version,
    node_warning: nodeWarning,
    gh_authenticated: ghAuthenticated,
  };
}
