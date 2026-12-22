import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { PROJECT_ROOT } from './helpers.ts';
import { TOOL_VERSION } from '../src/core/types.ts';

const SKILL_DIR = join(PROJECT_ROOT, 'skills', 'harness-kit');
const SKILL_PATH = join(SKILL_DIR, 'SKILL.md');

function readJson(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed));
  return parsed as Record<string, unknown>;
}

function assertContained(root: string, target: string): void {
  const rel = relative(root, target);
  assert.ok(
    rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)),
    `path escapes root: ${target}`,
  );
}

test('skill lives in skills/harness-kit with spec-compliant frontmatter and npm packaging', () => {
  assert.equal(existsSync(SKILL_PATH), true);
  assert.equal(existsSync(join(PROJECT_ROOT, 'skill')), false);

  const text = readFileSync(SKILL_PATH, 'utf8');
  const lines = text.split('\n');
  assert.equal(lines[0], '---');
  const end = lines.indexOf('---', 1);
  assert.ok(end > 1, 'frontmatter closing fence missing');
  const frontmatter = lines.slice(1, end).join('\n');
  const nameMatch = frontmatter.match(/^name:\s*(\S+)\s*$/m);
  const descMatch = frontmatter.match(/^description:\s*(.+)\s*$/m);
  assert.ok(nameMatch && descMatch);
  const name = nameMatch[1] as string;
  const description = descMatch[1] as string;

  assert.equal(name, basename(SKILL_DIR));
  assert.equal(dirname(SKILL_PATH), SKILL_DIR);
  assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(name.length <= 64);
  assert.ok(description.trim().length > 0 && description.length <= 1024);
  assert.ok(lines.length <= 500);

  const pkg = readJson(join(PROJECT_ROOT, 'package.json'));
  assert.deepEqual(pkg.files, ['dist', 'skills']);
});

test('skill command examples cover the exact CLI command set', () => {
  const help = execFileSync(
    process.execPath,
    [join(PROJECT_ROOT, 'src', 'cli', 'main.ts'), '--help'],
    {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
    },
  );
  const commandsBlock = help.split('Commands:\n')[1]?.split('\n\n')[0] ?? '';
  const helpCommands = new Set(
    commandsBlock
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[0])
      .filter(Boolean),
  );
  assert.ok(helpCommands.size > 0);

  const text = readFileSync(SKILL_PATH, 'utf8');
  const fences = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1] ?? '');
  const skillCommands = new Set<string>();
  for (const block of fences) {
    for (const m of block.matchAll(/\bharness-kit\s+([a-z]+)\b/g)) {
      if (m[1]) skillCommands.add(m[1]);
    }
  }
  assert.deepEqual(skillCommands, helpCommands);
});

test('Kimi and Claude plugin manifests match versions, names, and contained paths', () => {
  const pkg = readJson(join(PROJECT_ROOT, 'package.json'));
  const version = pkg.version as string;
  assert.equal(version, TOOL_VERSION);

  const kimi = readJson(join(PROJECT_ROOT, 'kimi.plugin.json'));
  assert.equal(kimi.name, 'harness-kit');
  assert.match(kimi.name, /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/);
  assert.equal(kimi.version, version);
  assert.equal(typeof kimi.skills, 'string');
  const skillsDir = resolve(PROJECT_ROOT, kimi.skills as string);
  assertContained(PROJECT_ROOT, skillsDir);
  assert.equal(existsSync(join(skillsDir, 'harness-kit', 'SKILL.md')), true);

  const claude = readJson(join(PROJECT_ROOT, '.claude-plugin', 'plugin.json'));
  assert.equal(claude.name, kimi.name);
  assert.equal(claude.version, version);
  const author = claude.author as Record<string, unknown> | undefined;
  assert.ok(author && typeof author.name === 'string' && author.name.length > 0);
  assert.equal('skills' in claude, false);

  const marketplace = readJson(join(PROJECT_ROOT, '.claude-plugin', 'marketplace.json'));
  assert.equal(marketplace.name, 'harness-kit');
  assert.match(marketplace.name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
  assert.notEqual(marketplace.name, 'fakeyang-harness-kit');
  const owner = marketplace.owner as Record<string, unknown> | undefined;
  assert.ok(owner && typeof owner.name === 'string' && owner.name.length > 0);
  const entries = marketplace.plugins as Array<Record<string, unknown>>;
  assert.equal(entries.length, 1);
  const entry = entries[0] as Record<string, unknown>;
  assert.equal(entry.name, claude.name);
  assert.equal(typeof entry.source, 'string');
  assert.ok((entry.source as string).startsWith('./'));
  assert.equal('version' in entry, false);
  assert.equal('skills' in entry, false);
  assertContained(PROJECT_ROOT, resolve(PROJECT_ROOT, entry.source as string));
});
