#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';

const DEFAULT_MAX_LINES = 150;
const REQUIRED_SECTIONS = ['## Commands', '## Conventions'];

function parseArgs(argv) {
  let maxLines = DEFAULT_MAX_LINES;
  const targets = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--max-lines' || arg.startsWith('--max-lines=')) {
      const raw = arg === '--max-lines' ? argv[index + 1] : arg.slice('--max-lines='.length);
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) {
        return { error: 'Invalid --max-lines value; expected a positive integer.' };
      }
      maxLines = value;
      if (arg === '--max-lines') index += 1;
    } else if (arg.startsWith('--')) {
      return { error: 'Unknown option: ' + arg };
    } else {
      targets.push(arg);
    }
  }
  return { maxLines, targets: targets.length > 0 ? targets : ['AGENTS.md'] };
}

function isHeading(line) {
  return /^#{1,6}\s/.test(line.trim());
}

function sectionBody(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) {
    return undefined;
  }
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (isHeading(line)) {
      break;
    }
    body.push(line);
  }
  return body.join('\n').trim();
}

function checkFile(target, maxLines) {
  if (!existsSync(target)) {
    return [target + ': AGENTS.md file does not exist'];
  }
  if (!statSync(target).isFile()) {
    return [target + ': AGENTS.md path is not a regular file'];
  }
  const raw = readFileSync(target, 'utf8');
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const contentLines = normalized
    .replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, ''))
    .split('\n');
  const errors = [];
  if (contentLines.join('').trim().length === 0) {
    errors.push(target + ': AGENTS.md is empty');
    return errors;
  }
  if (lines.length > maxLines) {
    errors.push(
      target + ': exceeds line budget of ' + maxLines + ' lines (found ' + lines.length + ')',
    );
  }
  for (const heading of REQUIRED_SECTIONS) {
    const body = sectionBody(contentLines, heading);
    if (body === undefined) {
      errors.push(target + ': missing required section: ' + heading);
    } else if (body.length === 0) {
      errors.push(target + ': section has no content: ' + heading);
    }
  }
  return errors;
}

const parsed = parseArgs(process.argv.slice(2));
if ('error' in parsed) {
  console.error(parsed.error);
  process.exit(1);
}
const errors = [];
for (const target of parsed.targets) {
  errors.push(...checkFile(target, parsed.maxLines));
}
if (errors.length > 0) {
  for (const error of errors) {
    console.error(error);
  }
  process.exit(1);
}
