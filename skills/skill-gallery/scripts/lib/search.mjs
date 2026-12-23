import { GalleryError, LIMITS, isNonEmptyString } from './common.mjs';
import { fetchSiteJson } from './site.mjs';

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'you',
  'your',
  'are',
  'into',
  'how',
  'use',
  'using',
  'skill',
  'skills',
]);

function tokenize(query) {
  const lower = query.toLowerCase();
  const ascii = lower.match(/[a-z0-9][a-z0-9+.#_-]*/g) ?? [];
  const cjkRuns = lower.match(/[\u3400-\u9fff]+/g) ?? [];
  const tokens = [];
  for (const token of ascii) {
    if (token.length >= 2 && !STOP_WORDS.has(token)) tokens.push(token);
  }
  for (const run of cjkRuns) {
    tokens.push(run);
    if (run.length > 1) {
      for (let index = 0; index < run.length - 1; index++) {
        tokens.push(run.slice(index, index + 2));
      }
    }
  }
  if (tokens.length === 0) tokens.push(...ascii);
  return [...new Set(tokens)].slice(0, 32);
}

function text(value) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}

function listText(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string').join(' ') : '';
}

function scoreSkill(skill, tokens) {
  const fields = [
    [text(skill.slug), 18],
    [text(skill.display_name), 14],
    [text(listText(skill.tags)), 9],
    [text(skill.description), 6],
    [text(listText(skill.platforms)), 4],
    [text(skill.author), 3],
    [text(skill.content_text), 2],
  ];
  let score = 0;
  let hits = 0;
  for (const token of tokens) {
    let matched = false;
    for (const [value, weight] of fields) {
      if (value && value.includes(token)) {
        score += weight;
        matched = true;
      }
    }
    if (matched) hits += 1;
  }
  if (hits === 0) return 0;
  return score + hits * 5;
}

export async function searchSkills(query, { limit = 5 } = {}) {
  if (typeof query !== 'string' || query.trim() === '') {
    throw new GalleryError('E_USAGE', 'search 需要非空的搜索关键词');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new GalleryError('E_USAGE', '--limit 必须是 1 到 20 的整数');
  }
  const index = await fetchSiteJson('assets/search-index.json', LIMITS.maxIndexBytes);
  if (!Array.isArray(index.skills)) {
    throw new GalleryError('E_SCHEMA', '搜索索引缺少 skills 数组', {
      path: 'assets/search-index.json',
    });
  }
  const tokens = tokenize(query);
  const candidates = index.skills
    .filter((skill) => skill && typeof skill === 'object' && isNonEmptyString(skill.slug))
    .map((skill) => ({ skill, score: scoreSkill(skill, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      const leftDate = isNonEmptyString(left.skill.updated_at) ? left.skill.updated_at : '';
      const rightDate = isNonEmptyString(right.skill.updated_at) ? right.skill.updated_at : '';
      if (rightDate !== leftDate) return rightDate.localeCompare(leftDate);
      return left.skill.slug.localeCompare(right.skill.slug);
    })
    .slice(0, limit)
    .map(({ skill }) => ({
      slug: skill.slug,
      display_name: isNonEmptyString(skill.display_name) ? skill.display_name : skill.slug,
      description: isNonEmptyString(skill.description) ? skill.description : null,
      tags: Array.isArray(skill.tags) ? skill.tags.filter(isNonEmptyString) : [],
      platforms: Array.isArray(skill.platforms) ? skill.platforms.filter(isNonEmptyString) : [],
      author: skill.author ?? null,
      license: skill.license ?? null,
      source_type: skill.source_type ?? null,
      repository_url: skill.repository_url ?? null,
      updated_at: skill.updated_at ?? null,
    }));
  return { query: query.trim(), tokens, candidates };
}
