#!/usr/bin/env node
import { GalleryError, resolveUserPath } from './lib/common.mjs';
import { downloadSkill } from './lib/download.mjs';
import { installSkill } from './lib/installer.mjs';
import { publishSkill } from './lib/publisher.mjs';
import { setupRepo } from './lib/setup.mjs';
import { searchSkills } from './lib/search.mjs';
import { getSkillInfo } from './lib/site.mjs';

const USAGE = `Skill Gallery CLI

  node scripts/gallery.mjs search <query...> [--limit N]
  node scripts/gallery.mjs info <slug>
  node scripts/gallery.mjs download <slug> --out <dir> [--replace]
  node scripts/gallery.mjs install <slug> --to <skills-dir> [--replace] [--accept-unverified]
  node scripts/gallery.mjs publish <path> [--meta <file>] [--slug <slug>] [--repo <dir>] [--expected-revision <sha>] [--apply] [--wait] [--replace]
  node scripts/gallery.mjs setup [--repo <dir>]

所有命令向 stdout 输出单行 JSON。上传类操作仅限授权维护者，预览不会写入远端。
`;

const SPECS = {
  search: { values: ['limit'], booleans: [], min: 1, max: Infinity },
  info: { values: [], booleans: [], min: 1, max: 1 },
  download: { values: ['out'], booleans: ['replace'], min: 1, max: 1 },
  install: {
    values: ['to'],
    booleans: ['replace', 'accept-unverified'],
    min: 1,
    max: 1,
  },
  publish: {
    values: ['meta', 'slug', 'repo', 'expected-revision'],
    booleans: ['apply', 'wait', 'replace'],
    min: 1,
    max: 1,
  },
  setup: { values: ['repo'], booleans: [], min: 0, max: 0 },
};

function parseFor(command, argv) {
  const spec = SPECS[command];
  const options = {};
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (spec.values.includes(name)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new GalleryError('E_USAGE', `--${name} 需要值`);
      }
      options[name] = value;
      index += 1;
    } else if (spec.booleans.includes(name)) {
      options[name] = true;
    } else {
      throw new GalleryError('E_USAGE', `未知选项 --${name}`);
    }
  }
  if (positional.length < spec.min || positional.length > spec.max) {
    throw new GalleryError('E_USAGE', `${command} 参数数量不正确`);
  }
  return { options, positional };
}

function requiredOption(options, name, command) {
  if (typeof options[name] !== 'string' || options[name].trim() === '') {
    throw new GalleryError('E_USAGE', `${command} 需要 --${name}`);
  }
  return options[name];
}

async function dispatch(argv) {
  const [command, ...rest] = argv;
  if (!command || !Object.hasOwn(SPECS, command)) {
    throw new GalleryError('E_USAGE', '缺少或未知命令');
  }
  const { options, positional } = parseFor(command, rest);
  if (command === 'search') {
    let limit = 5;
    if (options.limit !== undefined) {
      if (!/^\d+$/.test(options.limit)) {
        throw new GalleryError('E_USAGE', '--limit 必须是正整数');
      }
      limit = Number(options.limit);
    }
    const result = await searchSkills(positional.join(' '), { limit });
    return {
      exitCode: 0,
      output: {
        status: 'ok',
        query: result.query,
        count: result.candidates.length,
        candidates: result.candidates,
      },
    };
  }
  if (command === 'info') {
    const result = await getSkillInfo(positional[0]);
    return { exitCode: 0, output: { status: 'ok', skill: result.skill, warnings: result.warnings } };
  }
  if (command === 'download') {
    const out = resolveUserPath(requiredOption(options, 'out', 'download'));
    const output = await downloadSkill({
      slug: positional[0],
      out,
      replace: Boolean(options.replace),
    });
    return { exitCode: 0, output };
  }
  if (command === 'install') {
    const to = resolveUserPath(requiredOption(options, 'to', 'install'));
    const output = await installSkill({
      slug: positional[0],
      to,
      replace: Boolean(options.replace),
      acceptUnverified: Boolean(options['accept-unverified']),
    });
    return { exitCode: 0, output };
  }
  if (command === 'publish') {
    return publishSkill({
      inputPath: positional[0],
      metaPath: options.meta ?? null,
      slugArg: options.slug ?? null,
      repoArg: options.repo ?? null,
      expectedRevision: options['expected-revision'] ?? null,
      apply: Boolean(options.apply),
      wait: Boolean(options.wait),
      replace: Boolean(options.replace),
    });
  }
  const repo = options.repo ? resolveUserPath(options.repo) : null;
  const result = await setupRepo({ repo });
  return { exitCode: 0, output: result };
}

function failureOutput(error) {
  const payload = {
    status: 'failed',
    errors: [
      {
        code: error.code,
        path: error.path ?? null,
        message: error.message,
      },
    ],
  };
  if (error.extra && Object.keys(error.extra).length > 0) Object.assign(payload, error.extra);
  return payload;
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const result = await dispatch(argv);
    process.stdout.write(`${JSON.stringify(result.output)}\n`);
    return result.exitCode;
  } catch (error) {
    if (error instanceof GalleryError) {
      process.stdout.write(`${JSON.stringify(failureOutput(error))}\n`);
      return error.exitCode;
    }
    process.stdout.write(
      `${JSON.stringify({
        status: 'failed',
        errors: [{ code: 'E_INTERNAL', path: null, message: '命令执行失败' }],
      })}\n`,
    );
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
