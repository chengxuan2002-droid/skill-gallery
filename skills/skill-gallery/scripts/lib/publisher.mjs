import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { GalleryError, isNonEmptyString, resolveUserPath, validateSlug } from './common.mjs';
import {
  fetchRemote,
  findRepo,
  readRemoteFile,
  readRemoteHead,
  resolveRemoteBranch,
  runSkillCli,
  verifyOrigin,
} from './repo.mjs';

function metadataWarnings(record, existingRecord) {
  const warnings = [];
  if (!record || typeof record !== 'object') return warnings;
  if (!isNonEmptyString(record.license)) {
    warnings.push({
      code: 'W_LICENSE_MISSING',
      message: '元数据未填写许可，发布前请向用户确认授权情况。',
    });
  }
  if (!isNonEmptyString(record.source_type) && !isNonEmptyString(record.repository_url)) {
    warnings.push({
      code: 'W_SOURCE_UNCLEAR',
      message: '元数据未说明来源，发布前请向用户确认。',
    });
  }
  if (existingRecord?.source_tracking || record.source_tracking) {
    warnings.push({
      code: 'W_SOURCE_TRACKING',
      message: '该条目带有 source_tracking，后续自动同步可能覆盖手动更新。',
    });
  }
  return warnings;
}

async function loadCandidateInput({ inputPath, metaPath, slugArg }) {
  if (!isNonEmptyString(inputPath)) throw new GalleryError('E_USAGE', 'publish 需要 Skill 路径');
  const input = resolveUserPath(inputPath);
  let stats;
  try {
    stats = await fs.lstat(input);
  } catch {
    throw new GalleryError('E_USAGE', '候选路径不存在', { path: input });
  }
  if (stats.isSymbolicLink() || (!stats.isFile() && !stats.isDirectory())) {
    throw new GalleryError('E_USAGE', '候选路径必须是普通文件或目录', { path: input });
  }
  let meta = null;
  let absoluteMeta = null;
  if (metaPath) {
    absoluteMeta = resolveUserPath(metaPath);
    let raw;
    try {
      raw = await fs.readFile(absoluteMeta, 'utf8');
    } catch {
      throw new GalleryError('E_USAGE', '元数据文件无法读取', { path: absoluteMeta });
    }
    try {
      meta = JSON.parse(raw);
    } catch {
      throw new GalleryError('E_SCHEMA', '元数据不是合法 JSON', { path: absoluteMeta });
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      throw new GalleryError('E_SCHEMA', '元数据必须是 JSON 对象', { path: absoluteMeta });
    }
  }
  const slug = slugArg ?? (meta && isNonEmptyString(meta.slug) ? meta.slug : null);
  if (!slug) {
    throw new GalleryError('E_USAGE', '需要 --slug 或在 --meta 中提供 slug');
  }
  validateSlug(slug);
  if (slugArg && meta && meta.slug !== undefined && meta.slug !== slugArg) {
    throw new GalleryError('E_USAGE', '--slug 与 --meta 中的 slug 不一致', { path: absoluteMeta });
  }
  return { input, metaPath: absoluteMeta, meta, slug };
}

function inspectRepo(repoArg) {
  const repo = findRepo({ repoArg });
  verifyOrigin(repo);
  fetchRemote(repo);
  const branch = resolveRemoteBranch(repo);
  const head = readRemoteHead(repo, branch);
  return { repo, branch, head };
}

function parseRecord(raw) {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function previewWithMeta({ repo, input, metaPath, existingRaw }) {
  if (metaPath) {
    return runSkillCli({ repo, args: ['preview', input, '--meta', metaPath] });
  }
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-gallery-preview-'));
  const tempMeta = path.join(tempDir, 'meta.json');
  try {
    await fs.writeFile(tempMeta, existingRaw);
    return await runSkillCli({ repo, args: ['preview', input, '--meta', tempMeta] });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function cliFailure(cli) {
  if (cli.output) return { exitCode: cli.exitCode, output: cli.output };
  return {
    exitCode: cli.exitCode === 0 ? 6 : cli.exitCode,
    output: {
      status: 'failed',
      errors: [{ code: 'E_CLI', path: null, message: 'skill-cli 未返回可解析结果' }],
    },
  };
}

export async function publishSkill({
  inputPath,
  metaPath = null,
  slugArg = null,
  repoArg = null,
  expectedRevision = null,
  apply = false,
  wait = false,
  replace = false,
}) {
  if (!apply && wait) throw new GalleryError('E_USAGE', '--wait 只能与 --apply 一起使用');
  if (!apply && replace) throw new GalleryError('E_USAGE', '--replace 只能与 --apply 一起使用');
  if (expectedRevision !== null) {
    if (
      typeof expectedRevision !== 'string' ||
      !/^[0-9a-f]{40}$/.test(expectedRevision)
    ) {
      throw new GalleryError('E_USAGE', '--expected-revision 必须是 40 位小写十六进制提交');
    }
    if (!apply || !replace) {
      throw new GalleryError('E_USAGE', '--expected-revision 只能与 --apply --replace 一起使用');
    }
  }
  const candidate = await loadCandidateInput({ inputPath, metaPath, slugArg });
  const repoState = inspectRepo(repoArg);
  const catalogPath = `catalog/${candidate.slug}.json`;
  const existingRaw = readRemoteFile(repoState.repo, repoState.branch, catalogPath);
  const exists = existingRaw !== null;
  const existingRecord = parseRecord(existingRaw);

  if (!apply) {
    if (!exists && !candidate.metaPath) {
      throw new GalleryError('E_USAGE', '新增 Skill 需要 --meta <catalog-entry.json>');
    }
    const cli = await previewWithMeta({
      repo: repoState.repo,
      input: candidate.input,
      metaPath: candidate.metaPath,
      existingRaw,
    });
    if (cli.exitCode !== 0 || cli.output?.status === 'failed') return cliFailure(cli);
    return {
      exitCode: 0,
      output: {
        status: 'previewed',
        mode: exists ? 'replace' : 'add',
        slug: candidate.slug,
        content_revision: cli.output?.content_revision ?? null,
        content_status: 'previewed',
        deploy_status: 'pending',
        expected_revision: exists ? repoState.head : null,
        metadata_preserved: exists && !candidate.metaPath,
        would_write: false,
        repo: repoState.repo,
        branch: repoState.branch,
        warnings: metadataWarnings(candidate.meta ?? existingRecord, existingRecord),
        errors: [],
      },
    };
  }

  if (exists && !replace) {
    throw new GalleryError('E_CONFLICT', '远端已存在该 slug；确认替换请重新预览并在 apply 时加 --replace', {
      path: catalogPath,
    });
  }
  if (!exists && replace) {
    throw new GalleryError('E_CONFLICT', '远端不存在该 slug，不能执行替换；请重新预览并按新增处理', {
      path: catalogPath,
    });
  }
  if (!exists && !candidate.metaPath) {
    throw new GalleryError('E_USAGE', '新增 Skill 需要 --meta <catalog-entry.json>');
  }
  if (exists && replace) {
    if (!expectedRevision) {
      throw new GalleryError(
        'E_USAGE',
        '替换执行需要 --expected-revision <预览返回的 expected_revision>',
        { path: catalogPath },
      );
    }
    if (expectedRevision !== repoState.head) {
      throw new GalleryError('E_CONFLICT', '远端基线已变化；请重新预览后再确认替换', {
        path: catalogPath,
        extra: { expected: expectedRevision, actual: repoState.head },
      });
    }
  }
  const args = exists
    ? [
        'replace',
        candidate.slug,
        candidate.input,
        '--expected-revision',
        expectedRevision,
        '--publish',
      ]
    : ['add', candidate.input, '--meta', candidate.metaPath, '--publish'];
  if (exists && candidate.metaPath) args.push('--meta', candidate.metaPath);
  if (wait) args.push('--wait');
  const cli = await runSkillCli({ repo: repoState.repo, args });
  if (cli.exitCode !== 0 || !cli.output) return cliFailure(cli);
  return { exitCode: 0, output: cli.output };
}
