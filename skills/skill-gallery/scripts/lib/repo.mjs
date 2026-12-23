import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { GalleryError, resolveUserPath } from './common.mjs';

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

function runGit(repo, args, opts = {}) {
  return run('git', ['-C', repo, ...args], opts);
}

export function isGalleryRepo(target) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
    return (
      pkg.name === 'skill-gallery' &&
      fs.statSync(path.join(target, 'scripts', 'skill-cli.js')).isFile()
    );
  } catch {
    return false;
  }
}

export function defaultCacheRepo() {
  return path.join(os.homedir(), '.cache', 'skill-gallery', 'repo');
}

export function findRepo({ repoArg = null } = {}) {
  const explicit = [];
  if (repoArg) explicit.push(resolveUserPath(repoArg));
  if (process.env.SKILL_GALLERY_REPO) explicit.push(resolveUserPath(process.env.SKILL_GALLERY_REPO));
  for (const candidate of explicit) {
    if (isGalleryRepo(candidate)) return candidate;
    throw new GalleryError('E_REPO', '指定的目录不是 skill-gallery 仓库 checkout', {
      path: candidate,
    });
  }
  const auto = [process.cwd(), defaultCacheRepo()];
  for (const candidate of auto) {
    if (isGalleryRepo(candidate)) return path.resolve(candidate);
  }
  throw new GalleryError(
    'E_REPO',
    '未找到 skill-gallery 仓库 checkout；请使用 --repo、设置 SKILL_GALLERY_REPO，或在用户同意后运行 setup 子命令',
    { extra: { cache_path: defaultCacheRepo() } },
  );
}

function parseRemote(raw) {
  const value = raw.trim();
  if (
    /^file:\/\//i.test(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('/') ||
    value.startsWith('\\\\')
  ) {
    return { transport: 'local', local: true, official: false };
  }
  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return { transport: 'invalid', local: false, official: false };
    }
    const repoPath = decodeURIComponent(url.pathname)
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/i, '');
    const host = url.hostname.toLowerCase();
    const official =
      url.protocol === 'https:' &&
      (host === 'github.com' || host === 'www.github.com') &&
      repoPath.toLowerCase() === OFFICIAL_REPO;
    return { transport: url.protocol.replace(':', ''), host, repoPath, local: false, official };
  }
  if (/^ssh:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return { transport: 'invalid', local: false, official: false };
    }
    const repoPath = url.pathname
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/i, '')
      .toLowerCase();
    return {
      transport: 'ssh',
      host: url.hostname.toLowerCase(),
      repoPath,
      official: repoPath === OFFICIAL_REPO,
      local: false,
    };
  }
  const scp = value.match(/^(?:[^@\s/]+@)?([^:/\s]+):(.+)$/);
  if (scp) {
    const repoPath = scp[2]
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/i, '')
      .toLowerCase();
    return {
      transport: 'ssh',
      host: scp[1].toLowerCase(),
      repoPath,
      official: repoPath === OFFICIAL_REPO,
      local: false,
    };
  }
  return { transport: 'invalid', local: false, official: false };
}

export function verifyOrigin(repo) {
  const origin = runGit(repo, ['remote', 'get-url', 'origin'], { timeout: 30_000 });
  if (origin.code !== 0) {
    throw new GalleryError('E_REPO', '仓库没有可读取的 origin 远端', { path: repo });
  }
  const parsed = parseRemote(origin.stdout);
  if (!parsed.official && !parsed.local) {
    throw new GalleryError('E_REPO', '仓库 origin 不是官方 skill-gallery 仓库', { path: repo });
  }
  return parsed;
}

export function fetchRemote(repo) {
  const result = runGit(repo, ['fetch', '--quiet', 'origin'], { timeout: 180_000 });
  if (result.code !== 0) {
    throw new GalleryError('E_REPO', '无法读取远端基线（git fetch 失败）', { path: repo });
  }
}

export function resolveRemoteBranch(repo) {
  const result = runGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
    timeout: 30_000,
  });
  if (result.code === 0 && result.stdout.trim().startsWith('origin/')) {
    return result.stdout.trim().slice('origin/'.length);
  }
  return 'main';
}

export function readRemoteHead(repo, branch) {
  const result = runGit(repo, ['rev-parse', `refs/remotes/origin/${branch}`], { timeout: 30_000 });
  const sha = result.stdout.trim();
  if (result.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new GalleryError('E_REPO', '无法解析远端基线提交', { path: repo });
  }
  return sha;
}

export function readRemoteFile(repo, branch, relativePath) {
  const result = runGit(repo, ['show', `refs/remotes/origin/${branch}:${relativePath}`], {
    timeout: 60_000,
  });
  if (result.code !== 0) return null;
  return result.stdout;
}

export function runSkillCli({ repo, args, timeoutMs = null }) {
  if (!fs.existsSync(path.join(repo, 'node_modules'))) {
    throw new GalleryError('E_REPO', '仓库依赖未安装；请先在仓库执行 npm ci --ignore-scripts', {
      path: repo,
    });
  }
  const cliPath = path.join(repo, 'scripts', 'skill-cli.js');
  const waitMode = args.includes('--wait');
  const result = run(process.execPath, [cliPath, ...args], {
    cwd: repo,
    timeout: timeoutMs ?? (waitMode ? 1_800_000 : 180_000),
  });
  if (result.errorCode) {
    throw new GalleryError('E_CLI', '无法执行仓库 skill-cli', {
      extra: { spawn_code: result.errorCode },
    });
  }
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let output = null;
  if (lines.length > 0) {
    try {
      const parsed = JSON.parse(lines[lines.length - 1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) output = parsed;
    } catch {
      output = null;
    }
  }
  return { exitCode: result.code ?? 1, output };
}
