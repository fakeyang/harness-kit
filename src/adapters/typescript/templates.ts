import { commandToText } from '../../core/commands.ts';
import { expectedWiringText } from '../../core/ratchet.ts';
import type {
  ConstraintStage,
  PackageManagerName,
  RenderContext,
  TemplateDefinition,
} from '../../core/types.ts';

function packageCommand(
  packageManager: PackageManagerName,
  binary: string,
  ...args: string[]
): string[] {
  switch (packageManager) {
    case 'pnpm':
      return ['pnpm', 'exec', binary, ...args];
    case 'npm':
      return ['npx', '--no-install', binary, ...args];
    case 'yarn':
      return ['yarn', binary, ...args];
    case 'bun':
      return ['bunx', '--no-install', binary, ...args];
  }
}

export function executableCommand(
  packageManager: PackageManagerName,
  binary: string,
  ...args: string[]
): string[] {
  return packageCommand(packageManager, binary, ...args);
}

const OXLINT = `{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["typescript"],
  "categories": {
    "correctness": "error"
  },
  "options": {
    "reportUnusedDisableDirectives": "warn"
  },
  "env": {
    "builtin": true
  },
  "ignorePatterns": [
    "**/node_modules/**",
    "**/dist/**",
    "**/coverage/**",
    "**/.harness/**",
    "**/.yarn/**"
  ],
  "overrides": [
    {
      "files": ["src/**/*.{ts,tsx}", "scripts/**/*.{ts,tsx,mjs}", "vitest.config.ts"],
      "rules": {
        "no-var": "error",
        "prefer-const": "error",
        "no-unused-vars": "error"
      }
    }
  ]
}
`;

const PRETTIER = `{
  "semi": true,
  "singleQuote": true,
  "trailingComma": "all",
  "printWidth": 100
}
`;

const PRETTIER_IGNORE = `node_modules
dist
coverage
pnpm-lock.yaml
package-lock.json
.harness
.yarn
.githooks
`;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "vitest.config.ts"],
  "exclude": ["node_modules", "dist", "coverage", ".harness"]
}
`;

const VITEST = `import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
      },
    },
  },
});
`;

const NO_EMPTY_CATCH = `#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import ts from 'typescript';

const targets = process.argv.slice(2);
const roots = targets.length > 0 ? targets : ['src'];
const failures = [];

if (typeof ts.createSourceFile !== 'function') {
  console.error(
    'check-no-empty-catch requires the TypeScript 6 JavaScript compiler API (typescript@^6.0.3).',
  );
  process.exit(1);
}

function isSourceFile(name) {
  return /\\.(?:ts|tsx|mts|cts)$/.test(name) && !name.endsWith('.d.ts');
}

function collectFiles(root) {
  if (!existsSync(root)) {
    return [];
  }

  if (statSync(root).isFile()) {
    return isSourceFile(root) ? [root] : [];
  }

  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'coverage') {
      continue;
    }

    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(path));
    } else if (isSourceFile(path) && extname(path) !== '') {
      files.push(path);
    }
  }
  return files;
}

for (const root of roots) {
  for (const file of collectFiles(root)) {
    const text = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

    function visit(node) {
      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        failures.push({
          file: relative(process.cwd(), file) || file,
          line: position.line + 1,
          column: position.character + 1,
        });
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      \`\${failure.file}:\${failure.line}:\${failure.column}: empty catch block. Handle the error or explain why it is safe to ignore.\`,
    );
  }
  process.exitCode = 1;
}
`;

const GOOD_CATCH = `try {
  throw new Error('boom');
} catch (error) {
  console.error(error);
}
`;

const BAD_CATCH = `try {
  throw new Error('boom');
} catch {
}
`;

const NO_UNKNOWN_CAST = `#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import ts from 'typescript';

const targets = process.argv.slice(2);
const roots = targets.length > 0 ? targets : ['src'];
const failures = [];

if (typeof ts.createSourceFile !== 'function') {
  console.error(
    'check-no-unknown-cast requires the TypeScript 6 JavaScript compiler API (typescript@^6.0.3).',
  );
  process.exit(1);
}

function isSourceFile(name) {
  return /\\.(?:ts|tsx|mts|cts)$/.test(name) && !name.endsWith('.d.ts');
}

function unwrapType(type) {
  let current = type;
  while (ts.isParenthesizedTypeNode(current)) {
    current = current.type;
  }
  return current;
}

function collectFiles(root) {
  if (!existsSync(root)) {
    return [];
  }

  if (statSync(root).isFile()) {
    return isSourceFile(root) ? [root] : [];
  }

  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'coverage') {
      continue;
    }

    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(path));
    } else if (isSourceFile(path) && extname(path) !== '') {
      files.push(path);
    }
  }
  return files;
}

for (const root of roots) {
  for (const file of collectFiles(root)) {
    const text = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

    function visit(node) {
      if (
        (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
        unwrapType(node.type).kind === ts.SyntaxKind.UnknownKeyword
      ) {
        const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        failures.push({
          file: relative(process.cwd(), file) || file,
          line: position.line + 1,
          column: position.character + 1,
        });
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      \`\${failure.file}:\${failure.line}:\${failure.column}: as unknown cast is not allowed. Narrow or validate the value instead.\`,
    );
  }
  process.exitCode = 1;
}
`;

const GOOD_UNKNOWN_CAST = `interface Payload {
  ok: boolean;
}

export function parsePayload(input: unknown): Payload | null {
  if (typeof input === 'object' && input !== null && 'ok' in input) {
    const record = input as Record<string, unknown>;
    return typeof record.ok === 'boolean' ? { ok: record.ok } : null;
  }
  return null;
}

const rawText: unknown = 'done';
export const genericValue = Promise.resolve<unknown>(rawText);
export const directStringAssertion = <string>rawText;
`;

const BAD_UNKNOWN_CAST = `interface Payload {
  ok: boolean;
}

declare const raw: string;

export const forced = raw as unknown as Payload;
export const bareUnknown = raw as unknown;
export const parenthesized = raw as (unknown) as Payload;
export const doubleParenthesized = raw as ((unknown));
export const angleBracket = <unknown>raw;
export const parenthesizedAngle = <(unknown)>raw;
`;

const LINT_FIXTURE_GOOD = `export const value = 1;
`;

const LINT_FIXTURE_BAD = `debugger;
export const value = 1;
`;

const FORMAT_FIXTURE_GOOD = `export const value = { a: 1, b: 2 };
console.log(value);
`;

const FORMAT_FIXTURE_BAD = `export const value={a:1,b:2}
console.log(value)
`;

const FORMAT_FIXTURE_IGNORE = `# Intentionally empty: fixture checks replace the project ignore list.
`;

const TYPECHECK_FIXTURE_GOOD = `export const answer: number = 42;
`;

const TYPECHECK_FIXTURE_BAD = `export const answer: number = 'oops';
`;

const TYPECHECK_FIXTURE_CONFIG_GOOD = `{
  "extends": "../../../tsconfig.json",
  "include": ["./good.ts"],
  "exclude": []
}
`;

const TYPECHECK_FIXTURE_CONFIG_BAD = `{
  "extends": "../../../tsconfig.json",
  "include": ["./bad.ts"],
  "exclude": []
}
`;

const TEST_FIXTURE_GOOD = `import { describe, expect, it } from 'vitest';

describe('fixture', () => {
  it('passes', () => {
    expect(1).toBe(1);
  });
});
`;

const TEST_FIXTURE_BAD = `import { describe, expect, it } from 'vitest';

describe('fixture', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2);
  });
});
`;

const COVERAGE_FIXTURE_GOOD = `export function add(left: number, right: number): number {
  return left + right;
}
`;

const COVERAGE_FIXTURE_GOOD_TEST = `import { describe, expect, it } from 'vitest';
import { add } from './good';

describe('add', () => {
  it('adds two numbers', () => {
    expect(add(1, 2)).toBe(3);
  });
});
`;

const COVERAGE_FIXTURE_BAD = `export function classify(value: number): string {
  if (value > 0) {
    return 'positive';
  }
  return 'non-positive';
}
`;

const COVERAGE_FIXTURE_BAD_TEST = `import { describe, expect, it } from 'vitest';
import { classify } from './bad';

describe('classify', () => {
  it('classifies positive numbers', () => {
    expect(classify(1)).toBe('positive');
  });
});
`;

function vitestFixtureConfig(include: string, coverageInclude?: string): string {
  const coverageBlock =
    coverageInclude === undefined
      ? ''
      : `      coverage: {
        include: ['${coverageInclude}'],
        exclude: [],
        reportsDirectory: fileURLToPath(new URL('../../../coverage/harness-selftest', import.meta.url)),
      },
`;

  return `import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from '../../../vitest.config.ts';

export default mergeConfig(
  baseConfig,
  defineConfig({
    cacheDir: fileURLToPath(new URL('../../../node_modules/.cache/harness-vitest', import.meta.url)),
    test: {
      root: fileURLToPath(new URL('.', import.meta.url)),
      include: ['${include}'],
${coverageBlock}    },
  }),
);
`;
}

function fallbackStageCommands(
  packageManager: PackageManagerName,
  stage: ConstraintStage,
): string[] {
  const custom = commandToText(['node', 'scripts/check-no-empty-catch.mjs']);
  switch (stage) {
    case 'pre-commit':
      return [
        commandToText(executableCommand(packageManager, 'oxlint', '.')),
        commandToText(executableCommand(packageManager, 'prettier', '--check', '.')),
        custom,
      ];
    case 'pre-push':
      return [
        commandToText(executableCommand(packageManager, 'tsc', '--noEmit')),
        commandToText(executableCommand(packageManager, 'vitest', 'run')),
      ];
    case 'ci':
      return [
        commandToText(executableCommand(packageManager, 'oxlint', '.')),
        commandToText(executableCommand(packageManager, 'prettier', '--check', '.')),
        commandToText(executableCommand(packageManager, 'tsc', '--noEmit')),
        commandToText(executableCommand(packageManager, 'vitest', 'run', '--coverage')),
        custom,
      ];
  }
}

function hookLines(context: RenderContext, stage: 'pre-commit' | 'pre-push'): string[] {
  if (context.constraints === undefined) {
    return fallbackStageCommands(context.packageManager, stage);
  }
  return context.constraints
    .filter((constraint) => constraint.stages.includes(stage))
    .map((constraint) => {
      const command = expectedWiringText(constraint, constraint.mode, context.baselinePath);
      return constraint.mode === 'report' ? `${command} || true` : command;
    });
}

function preCommit(context: RenderContext): string {
  const lines = hookLines(context, 'pre-commit');
  return lines.length > 0 ? `#!/bin/sh\nset -eu\n\n${lines.join('\n')}\n` : '#!/bin/sh\nset -eu\n';
}

function prePush(context: RenderContext): string {
  const lines = hookLines(context, 'pre-push');
  return lines.length > 0 ? `#!/bin/sh\nset -eu\n\n${lines.join('\n')}\n` : '#!/bin/sh\nset -eu\n';
}

function ciSteps(context: RenderContext): string[] {
  if (context.constraints === undefined) {
    return fallbackStageCommands(context.packageManager, 'ci').map(
      (command) => `      - run: ${command}`,
    );
  }
  return context.constraints
    .filter((constraint) => constraint.stages.includes('ci'))
    .map((constraint) => {
      const run = `      - run: ${expectedWiringText(constraint, constraint.mode, context.baselinePath)}`;
      return constraint.mode === 'report' ? `${run}\n        continue-on-error: true` : run;
    });
}

function pnpmVersion(context: RenderContext): string {
  const spec = context.packageManagerSpec;
  if (spec !== undefined && spec.startsWith('pnpm@')) {
    const version = spec.slice('pnpm@'.length).split('+')[0]?.trim() ?? '';
    if (/^\d+\.\d+\.\d+$/.test(version)) return version;
  }
  return '10';
}

function yarnInstallCommand(context: RenderContext): string {
  const match = context.packageManagerSpec?.match(/^yarn@(\d+)/);
  const major = match?.[1] === undefined ? 1 : Number(match[1]);
  return major >= 2 ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
}

function ci(context: RenderContext): string {
  const steps = ciSteps(context);
  const stepsBlock = steps.length > 0 ? `${steps.join('\n')}\n` : '';

  if (context.packageManager === 'pnpm') {
    return `name: Harness checks

on:
  push:
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: ${pnpmVersion(context)}
          run_install: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
${stepsBlock}`;
  }

  if (context.packageManager === 'npm') {
    return `name: Harness checks

on:
  push:
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci
${stepsBlock}`;
  }

  if (context.packageManager === 'yarn') {
    return `name: Harness checks

on:
  push:
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: corepack enable
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: yarn
      - run: ${yarnInstallCommand(context)}
${stepsBlock}`;
  }

  return `name: Harness checks

on:
  push:
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
${stepsBlock}`;
}

function agentsMd(context: RenderContext): string {
  const pm = context.packageManager;
  const install = `${pm} install`;
  const checkLines = [
    ...new Set(
      (context.constraints ?? [])
        .filter((constraint) => constraint.checkCommand.length > 0)
        .map((constraint) => `- \`${commandToText(constraint.checkCommand)}\``),
    ),
  ];
  if (!checkLines.includes(`- \`node scripts/check-agents-md.mjs\``)) {
    checkLines.push('- `node scripts/check-agents-md.mjs`');
  }

  return `# ${context.projectName}

Instructions for AI coding agents and contributors working on this repository.

## Commands

- Package manager: ${pm}
- Install dependencies: \`${install}\`
${checkLines.join('\n')}

## Conventions

- Keep changes minimal, reviewable, and consistent with existing project patterns.
- Never commit secrets or credentials; read them from environment variables.
- Keep this file within 150 lines with non-empty Commands and Conventions sections.

## Review workflow

- For non-trivial code, test, or template changes, hand the finished diff to an independent reviewer that did not write it (a fresh subagent or a new session, read-only, without git commit or push access).
- Triage findings instead of applying them blindly; send only confirmed bugs, regressions, and rule violations to a separate fixer (never edit files in the reviewer role), who adds regression tests and updates affected docs without committing or pushing.
- Re-run the project checks above and have the reviewer re-check the fixes (at most two follow-up rounds) before reporting the change as done.
`;
}

const CHECK_AGENTS_MD = `#!/usr/bin/env node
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
  return /^#{1,6}\\s/.test(line.trim());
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
  return body.join('\\n').trim();
}

function checkFile(target, maxLines) {
  if (!existsSync(target)) {
    return [target + ': AGENTS.md file does not exist'];
  }
  if (!statSync(target).isFile()) {
    return [target + ': AGENTS.md path is not a regular file'];
  }
  const raw = readFileSync(target, 'utf8');
  const normalized = raw.replace(/\\r\\n/g, '\\n');
  const lines = normalized.split('\\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const contentLines = normalized
    .replace(/<!--[\\s\\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\\n]/g, ''))
    .split('\\n');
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
`;

const AGENTS_MD_GOOD = `# Fixture project

## Commands

- Install dependencies: pnpm install
- Test: pnpm test

## Conventions

- Keep changes minimal and reviewable.
`;

const AGENTS_MD_BAD = `# Fixture project

## Commands

- Install dependencies: pnpm install
`;

const PR_TEMPLATE = `## Motivation

<!-- Why is this change needed? What problem does it solve? -->

## Changes

<!-- What changed, and why is this approach used? -->

## Testing

<!-- Commands run and their results (for example tests, lint, and typecheck). -->

- [ ] Relevant project checks pass locally
- [ ] Edge cases and failure paths were considered

### Not verified

<!-- List what was not verified and why (environment, cost, or missing fixtures), or write "None". -->
`;

const PR_AI_DECLARATION_TEMPLATE = `## Motivation

<!-- Why is this change needed? -->

## Changes

<!-- What changed, and why this approach? -->

## Testing

<!-- Commands run and their results. -->

### Not verified

<!-- What was not verified and why, or write "None". -->

## AI assistance declaration

| Item                          | Details                                                      |
| ----------------------------- | ------------------------------------------------------------ |
| AI agent used                 | <!-- Tool/model and version, or "none" -->                   |
| Scope of AI contribution      | <!-- Files or sections drafted or modified by AI -->         |
| Human review and verification | <!-- What a human checked independently of the AI output --> |
`;

const ISSUE_TEMPLATE_BUG = `---
name: Bug report
about: Report a reproducible bug or unexpected behavior
---

## Summary

<!-- What happened, and what did you expect instead? -->

## Steps to reproduce

1. <!-- Step 1 -->
2. <!-- Step 2 -->

## Environment

<!-- OS, Node.js version, package manager and version. -->

## Logs and evidence

<!-- Paste relevant error output. Redact secrets, tokens, and personal data. -->
`;

const ISSUE_TEMPLATE_FEATURE = `---
name: Feature request
about: Suggest an improvement or new capability
---

## Problem or motivation

<!-- What user or maintainer problem does this solve? -->

## Proposed change

<!-- What should change? Keep the desired outcome concrete. -->

## Alternatives considered

<!-- Other approaches or workarounds you weighed. -->

## Additional context

<!-- Links, examples, or constraints (optional). -->
`;

const ISSUE_TEMPLATE_CONFIG = `blank_issues_enabled: true
`;

const DEPENDABOT_CONFIG = `version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
`;

const GITHUB_AGENTS_MD = `# GitHub configuration conventions

Instructions for agents editing files under \`.github/\`.

- Preserve existing required CI job names (for example \`checks\`) and triggers unless the owner explicitly approves renaming them.
- Keep workflow permissions minimal (\`permissions: contents: read\` or narrower job-level scopes); do not add broad write tokens or expose secrets to untrusted pull requests.
- Do not weaken hook or CI gates with \`|| true\`, \`continue-on-error: true\`, or skipped checks for constraints marked \`enforce\` in \`.harness/manifest.json\`.
- Keep Dependabot \`cooldown\` and \`schedule.interval\` settings explicit; do not add organization-internal labels or registry credentials.
- Edit \`.harness/manifest.json\` only through the harness-kit CLI, never by hand.
`;

const RATCHET_WRAPPER = `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

const SEP = String.fromCharCode(92);

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function collapse(text) {
  return String(text).replace(/\\s+/g, ' ').trim();
}

function normalizeRel(root, file) {
  const replaced = String(file).split(SEP).join('/');
  const rel = isAbsolute(replaced) ? relative(root, replaced).split(SEP).join('/') : replaced;
  return rel.startsWith('./') ? rel.slice(2) : rel;
}

function fail(message) {
  console.error('ratchet: ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const sepIndex = argv.indexOf('--');
  const flags = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
  const command = sepIndex === -1 ? [] : argv.slice(sepIndex + 1);
  const out = { id: '', extractor: '', baseline: '', command };
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i];
    const value = flags[i + 1];
    if (key === '--id') out.id = value || '';
    else if (key === '--extractor') out.extractor = value || '';
    else if (key === '--baseline') out.baseline = value || '';
    else return { error: 'Unknown option: ' + String(key) };
  }
  if (!out.id || !out.extractor || !out.baseline || out.command.length === 0) {
    return { error: 'Expected --id <id> --extractor <kind> --baseline <path> -- <command...>' };
  }
  return out;
}

function toolCommand(command, extractor) {
  const args = command.slice();
  const setFlagValue = (flag, value) => {
    const eqIndex = args.findIndex((a) => a.startsWith(flag + '='));
    if (eqIndex !== -1) {
      args[eqIndex] = flag + '=' + value;
      return;
    }
    const index = args.indexOf(flag);
    if (index !== -1) {
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('-')) args[index + 1] = value;
      else args.splice(index + 1, 0, value);
    } else {
      args.push(flag, value);
    }
  };
  if (extractor === 'oxlint') {
    setFlagValue('--format', 'json');
  } else if (extractor === 'prettier') {
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--check' || args[i] === '-c') args[i] = '--list-different';
    }
    if (!args.includes('--list-different')) args.push('--list-different');
  } else if (extractor === 'tsc') {
    setFlagValue('--pretty', 'false');
  }
  return args;
}

function extractViolations(extractor, result, root) {
  const exitCode = result.exitCode;
  const crash = () => ({
    error:
      'Underlying check failed with exit ' +
      String(exitCode) +
      ' and no parseable findings:\\n' +
      (result.stdout + '\\n' + result.stderr).slice(0, 2000),
  });

  if (exitCode === null) return crash();

  if (extractor === 'oxlint') {
    let parsed;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      return crash();
    }
    if (!parsed || !Array.isArray(parsed.diagnostics)) return crash();
    const diagnostics = parsed.diagnostics;
    if (exitCode !== 0 && diagnostics.length === 0) return crash();
    return {
      items: diagnostics.map((diag) => {
        const labels = Array.isArray(diag.labels) ? diag.labels : [];
        const span = (labels[0] && labels[0].span) || {};
        const file = normalizeRel(root, diag.filename || '');
        const code = String(diag.code || 'unknown');
        const message = collapse(diag.message || '');
        const position =
          typeof span.line === 'number' && typeof span.column === 'number'
            ? ':' + span.line + ':' + span.column
            : '';
        return {
          hash: sha256Hex(file + '\\u0000' + code + '\\u0000' + message),
          label: file + position + ': ' + message + ' [' + code + ']',
        };
      }),
    };
  }

  if (extractor === 'prettier') {
    if (exitCode === 0) return { items: [] };
    if (exitCode !== 1) return crash();
    const files = result.stdout
      .split(/\\r?\\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (files.length === 0) return crash();
    return {
      items: files.map((rawFile) => {
        const file = normalizeRel(root, rawFile);
        return { hash: sha256Hex(file), label: file + ': formatting differs' };
      }),
    };
  }

  if (extractor === 'tsc') {
    const lines = (result.stdout + '\\n' + result.stderr).split(/\\r?\\n/);
    const items = [];
    let current = null;
    const flush = () => {
      if (current === null) return;
      const message = collapse(current.parts.join(' '));
      items.push({
        hash: sha256Hex(current.file + '\\u0000' + current.code + '\\u0000' + message),
        label:
          current.file +
          ':' +
          current.line +
          ':' +
          current.col +
          ': ' +
          message +
          ' [' +
          current.code +
          ']',
      });
      current = null;
    };
    for (const line of lines) {
      if (/^error TS\\d+:/.test(line)) return crash();
      const match = line.match(/^(.+?)\\((\\d+),(\\d+)\\): error (TS\\d+): (.*)$/);
      if (match !== null) {
        flush();
        current = {
          file: normalizeRel(root, match[1]),
          line: match[2],
          col: match[3],
          code: match[4],
          parts: [match[5]],
        };
      } else if (current !== null && /^\\s+\\S/.test(line)) {
        current.parts.push(line);
      } else {
        flush();
      }
    }
    flush();
    if (exitCode !== 0 && items.length === 0) return crash();
    return { items };
  }

  const lines = (result.stdout + '\\n' + result.stderr).split(/\\r?\\n/);
  const items = [];
  for (const line of lines) {
    const match = line.match(/^(.+):(\\d+):(\\d+): empty catch block\\./);
    if (match === null) continue;
    const file = normalizeRel(root, match[1]);
    items.push({
      hash: sha256Hex(file + '\\u0000empty-catch'),
      label: file + ':' + match[2] + ':' + match[3] + ': empty catch block',
    });
  }
  if (exitCode !== 0 && items.length === 0) return crash();
  return { items };
}

const parsedArgs = parseArgs(process.argv.slice(2));
if ('error' in parsedArgs) fail(parsedArgs.error);
const opts = parsedArgs;

let baselineRaw;
let baselineData;
let manifest;
try {
  baselineRaw = readFileSync(opts.baseline, 'utf8');
  baselineData = JSON.parse(baselineRaw);
  manifest = JSON.parse(readFileSync('.harness/manifest.json', 'utf8'));
} catch (error) {
  fail(
    'Cannot read baseline or manifest (' +
      (error && error.message ? error.message : String(error)) +
      '). Run harness-kit baseline --apply first.',
  );
}

if (
  !manifest ||
  !manifest.baseline ||
  manifest.baseline.path !== opts.baseline ||
  manifest.baseline.sha256 !== sha256Hex(baselineRaw)
) {
  fail(
    'Baseline hash or path does not match manifest.baseline (modified outside harness-kit baseline?). ' +
      'Run harness-kit baseline --apply or restore the baseline file.',
  );
}

if (
  !baselineData ||
  baselineData.version !== 1 ||
  !baselineData.constraints ||
  !Array.isArray(baselineData.constraints[opts.id])
) {
  fail(
    'No ratchet baseline entry for ' +
      opts.id +
      ' in ' +
      opts.baseline +
      '. Run harness-kit baseline --apply.',
  );
}

const entries = baselineData.constraints[opts.id];
for (const entry of entries) {
  if (!entry || typeof entry.hash !== 'string') {
    fail('Malformed baseline entry for ' + opts.id + '. Run harness-kit baseline --apply.');
  }
}

const root = process.cwd();
const command = toolCommand(opts.command, opts.extractor);
const run = spawnSync(command[0], command.slice(1), {
  cwd: root,
  encoding: 'utf8',
  shell: false,
  maxBuffer: 64 * 1024 * 1024,
});
if (run.error) fail('Could not run underlying command: ' + run.error.message);

const extracted = extractViolations(
  opts.extractor,
  { exitCode: run.status, stdout: run.stdout || '', stderr: run.stderr || '' },
  root,
);
if ('error' in extracted) fail(extracted.error);

const budget = new Map();
for (const entry of entries) budget.set(entry.hash, (budget.get(entry.hash) || 0) + 1);
const newItems = [];
for (const item of extracted.items) {
  const remaining = budget.get(item.hash) || 0;
  if (remaining > 0) budget.set(item.hash, remaining - 1);
  else newItems.push(item);
}
let fixedCount = 0;
for (const count of budget.values()) fixedCount += count;

if (newItems.length > 0) {
  console.error(
    'ratchet: ' +
      newItems.length +
      ' new violation(s) for ' +
      opts.id +
      ' are not in the baseline (fix them or reduce legacy count before updating baseline):',
  );
  for (const item of newItems) console.error('  - ' + item.label);
  process.exit(1);
}

console.log(
  'ratchet: 0 new violations for ' +
    opts.id +
    ' (current ' +
    extracted.items.length +
    ', baseline ' +
    entries.length +
    ', fixed-since-baseline ' +
    fixedCount +
    ').',
);
`;

export const typescriptTemplates: readonly TemplateDefinition[] = [
  {
    id: 'ts/ratchet-wrapper',
    version: 2,
    description: 'Zero-dependency ratchet baseline comparison wrapper',
    render: () => RATCHET_WRAPPER,
  },
  {
    id: 'repo/agents-md',
    version: 1,
    description: 'Seeded project AGENTS.md skeleton',
    render: (context) => agentsMd(context),
  },
  {
    id: 'repo/pr-template',
    version: 1,
    description: 'Seeded pull request template',
    render: () => PR_TEMPLATE,
  },
  {
    id: 'repo/pr-ai-declaration',
    version: 1,
    description: 'Seeded optional pull request template with AI declaration',
    render: () => PR_AI_DECLARATION_TEMPLATE,
  },
  {
    id: 'repo/issue-template-bug',
    version: 1,
    description: 'Seeded bug report issue template',
    render: () => ISSUE_TEMPLATE_BUG,
  },
  {
    id: 'repo/issue-template-feature',
    version: 1,
    description: 'Seeded feature request issue template',
    render: () => ISSUE_TEMPLATE_FEATURE,
  },
  {
    id: 'repo/issue-template-config',
    version: 1,
    description: 'Seeded issue template chooser config',
    render: () => ISSUE_TEMPLATE_CONFIG,
  },
  {
    id: 'repo/dependabot',
    version: 1,
    description: 'Seeded Dependabot configuration with weekly schedule and cooldown',
    render: () => DEPENDABOT_CONFIG,
  },
  {
    id: 'repo/github-agents-md',
    version: 1,
    description: 'Seeded .github/AGENTS.md CI and governance conventions',
    render: () => GITHUB_AGENTS_MD,
  },
  {
    id: 'repo/check-agents-md',
    version: 1,
    description: 'Zero-dependency AGENTS.md section and line-budget check',
    render: () => CHECK_AGENTS_MD,
  },
  {
    id: 'repo/agents-md-good',
    version: 1,
    description: 'Positive fixture for the AGENTS.md check',
    render: () => AGENTS_MD_GOOD,
  },
  {
    id: 'repo/agents-md-bad',
    version: 1,
    description: 'Negative fixture for the AGENTS.md check',
    render: () => AGENTS_MD_BAD,
  },
  {
    id: 'ts/oxlint',
    version: 2,
    description: 'Oxlint configuration',
    render: () => OXLINT,
  },
  {
    id: 'ts/prettier',
    version: 1,
    description: 'Prettier configuration',
    render: () => PRETTIER,
  },
  {
    id: 'ts/prettier-ignore',
    version: 3,
    description: 'Prettier ignore list',
    render: () => PRETTIER_IGNORE,
  },
  {
    id: 'ts/tsconfig',
    version: 1,
    description: 'Strict TypeScript configuration',
    render: () => TSCONFIG,
  },
  {
    id: 'ts/vitest',
    version: 1,
    description: 'Vitest and coverage configuration',
    render: () => VITEST,
  },
  {
    id: 'ts/no-empty-catch',
    version: 1,
    description: 'Project-owned no-empty-catch check',
    render: () => NO_EMPTY_CATCH,
  },
  {
    id: 'ts/no-empty-catch-good',
    version: 1,
    description: 'Positive fixture for the no-empty-catch check',
    render: () => GOOD_CATCH,
  },
  {
    id: 'ts/no-empty-catch-bad',
    version: 1,
    description: 'Negative fixture for the no-empty-catch check',
    render: () => BAD_CATCH,
  },
  {
    id: 'ts/no-unknown-cast',
    version: 2,
    description: 'Project-owned no-unknown-cast check',
    render: () => NO_UNKNOWN_CAST,
  },
  {
    id: 'ts/no-unknown-cast-good',
    version: 2,
    description: 'Positive fixture for the no-unknown-cast check',
    render: () => GOOD_UNKNOWN_CAST,
  },
  {
    id: 'ts/no-unknown-cast-bad',
    version: 2,
    description: 'Negative fixture for the no-unknown-cast check',
    render: () => BAD_UNKNOWN_CAST,
  },
  {
    id: 'ts/lint-fixture-good',
    version: 1,
    description: 'Positive fixture for the Oxlint check',
    render: () => LINT_FIXTURE_GOOD,
  },
  {
    id: 'ts/lint-fixture-bad',
    version: 1,
    description: 'Negative fixture for the Oxlint check',
    render: () => LINT_FIXTURE_BAD,
  },
  {
    id: 'ts/format-fixture-good',
    version: 1,
    description: 'Positive fixture for the Prettier check',
    render: () => FORMAT_FIXTURE_GOOD,
  },
  {
    id: 'ts/format-fixture-bad',
    version: 1,
    description: 'Negative fixture for the Prettier check',
    render: () => FORMAT_FIXTURE_BAD,
  },
  {
    id: 'ts/format-fixture-ignore',
    version: 1,
    description: 'Ignore file used by the Prettier fixture selftest',
    render: () => FORMAT_FIXTURE_IGNORE,
  },
  {
    id: 'ts/typecheck-fixture-good',
    version: 1,
    description: 'Positive fixture for the TypeScript type check',
    render: () => TYPECHECK_FIXTURE_GOOD,
  },
  {
    id: 'ts/typecheck-fixture-bad',
    version: 1,
    description: 'Negative fixture for the TypeScript type check',
    render: () => TYPECHECK_FIXTURE_BAD,
  },
  {
    id: 'ts/typecheck-fixture-config-good',
    version: 1,
    description: 'TypeScript config for the positive typecheck fixture',
    render: () => TYPECHECK_FIXTURE_CONFIG_GOOD,
  },
  {
    id: 'ts/typecheck-fixture-config-bad',
    version: 1,
    description: 'TypeScript config for the negative typecheck fixture',
    render: () => TYPECHECK_FIXTURE_CONFIG_BAD,
  },
  {
    id: 'ts/test-fixture-good',
    version: 1,
    description: 'Positive fixture for the test check',
    render: () => TEST_FIXTURE_GOOD,
  },
  {
    id: 'ts/test-fixture-bad',
    version: 1,
    description: 'Negative fixture for the test check',
    render: () => TEST_FIXTURE_BAD,
  },
  {
    id: 'ts/test-fixture-config-good',
    version: 3,
    description: 'Vitest config for the positive test fixture',
    render: () => vitestFixtureConfig('good.test.ts'),
  },
  {
    id: 'ts/test-fixture-config-bad',
    version: 3,
    description: 'Vitest config for the negative test fixture',
    render: () => vitestFixtureConfig('bad.test.ts'),
  },
  {
    id: 'ts/coverage-fixture-good',
    version: 1,
    description: 'Positive source fixture for the coverage check',
    render: () => COVERAGE_FIXTURE_GOOD,
  },
  {
    id: 'ts/coverage-fixture-good-test',
    version: 1,
    description: 'Positive test fixture for the coverage check',
    render: () => COVERAGE_FIXTURE_GOOD_TEST,
  },
  {
    id: 'ts/coverage-fixture-bad',
    version: 1,
    description: 'Negative source fixture for the coverage check',
    render: () => COVERAGE_FIXTURE_BAD,
  },
  {
    id: 'ts/coverage-fixture-bad-test',
    version: 1,
    description: 'Negative test fixture for the coverage check',
    render: () => COVERAGE_FIXTURE_BAD_TEST,
  },
  {
    id: 'ts/coverage-fixture-config-good',
    version: 4,
    description: 'Vitest coverage config for the positive coverage fixture',
    render: () => vitestFixtureConfig('good.test.ts', 'good.ts'),
  },
  {
    id: 'ts/coverage-fixture-config-bad',
    version: 4,
    description: 'Vitest coverage config for the negative coverage fixture',
    render: () => vitestFixtureConfig('bad.test.ts', 'bad.ts'),
  },
  {
    id: 'ts/pre-commit',
    version: 3,
    description: 'Git pre-commit hook',
    render: (context) => preCommit(context),
  },
  {
    id: 'ts/pre-push',
    version: 4,
    description: 'Git pre-push hook',
    render: (context) => prePush(context),
  },
  {
    id: 'ts/ci',
    version: 5,
    description: 'GitHub Actions harness checks',
    render: (context) => ci(context),
  },
];
