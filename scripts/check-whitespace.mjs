#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dirs = ['src', 'tests', 'scripts', 'docs', 'skill', '.github'];
const extraFiles = [
  'AGENTS.md',
  'README.md',
  'README.zh-CN.md',
  'package.json',
  'tsconfig.json',
  'tsconfig.build.json',
  '.oxlintrc.json',
  '.prettierrc.json',
];
const textExtension = /\.(?:ts|mts|cts|mjs|js|json|md|yml|yaml)$/;

function collect(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  const files = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) files.push(...collect(child));
    else if (textExtension.test(entry.name)) files.push(child);
  }
  return files;
}

const failures = [];
for (const file of [...dirs.flatMap(collect), ...extraFiles]) {
  if (!existsSync(file)) continue;
  const text = readFileSync(file, 'utf8');
  if (text.includes('\r')) {
    failures.push(`${file}: contains CR/CRLF line endings; use LF`);
  }
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (/[ \t]+$/.test(lines[index])) {
      failures.push(`${file}:${index + 1}: trailing whitespace`);
    }
  }
  if (text.length > 0 && !text.endsWith('\n')) {
    failures.push(`${file}: missing final newline`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
