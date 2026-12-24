import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { inspectProject } from '../src/app/inspect.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { HarnessError } from '../src/core/errors.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest } from '../src/core/manifest.ts';
import test from 'node:test';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

test('inspect detects the TypeScript adapter and package manager', (t) => {
  const root = makeTypeScriptProject(t);
  const result = inspectProject(root);

  assert.equal(result.project.stack, 'typescript-node');
  assert.equal(result.project.packageManager, 'pnpm');
  assert.equal(result.adapter?.id, 'typescript-node');
});

test('plan is read-only and produces the first vertical slice', (t) => {
  const root = makeTypeScriptProject(t);
  const { projectPlan } = buildProjectPlan(root);

  assert.equal(projectPlan.preset, 'minimal');
  assert.equal(projectPlan.constraints.length, 7);
  assert.equal(
    projectPlan.constraints.some((constraint) => constraint.id === 'repo/agents-md'),
    true,
  );
  assert.equal(projectPlan.files.length, 34);
  assert.equal(projectPlan.conflicts.length, 0);
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), false);
  assert.equal(
    projectPlan.requiredPackages.some((spec) => spec.startsWith('typescript@')),
    true,
  );
  assert.equal(
    projectPlan.constraints.every((constraint) => constraint.selftest.mode === 'fixture'),
    true,
  );
  assert.equal(
    projectPlan.constraints.every(
      (constraint) => constraint.selftest.negativeMustContain !== undefined,
    ),
    true,
  );
});

test('init writes generated files and a manifest', (t) => {
  const root = makeTypeScriptProject(t);
  const result = initializeProject(root);

  assert.equal(result.files.length, 34);
  assert.equal(result.constraints.length, 7);
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), true);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), true);
  assert.equal(existsSync(join(root, '.github', 'workflows', 'ci.yml')), true);
  assert.equal(existsSync(join(root, 'AGENTS.md')), true);
  assert.equal(existsSync(join(root, 'scripts', 'check-agents-md.mjs')), true);

  const manifest = readManifest(root);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.preset, 'minimal');
  assert.equal(manifest.constraints.length, 7);
  assert.equal(manifest.files.length, 34);
  assert.equal(manifest.files.find((file) => file.path === 'AGENTS.md')?.ownership, 'seeded');
  assert.equal(
    manifest.files.every((file) => file.sha256.length === 64),
    true,
  );
  assert.equal(
    manifest.constraints.every((constraint) => constraint.selftest.mode === 'fixture'),
    true,
  );
});

test('init activates generated hooks in a Git repository', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('git is not available');
    return;
  }

  const root = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });

  const result = initializeProject(root);
  assert.equal(result.hooks.installed, true);

  const hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(hooksPath, '.githooks');
});

test('init refuses to overwrite an existing managed file', (t) => {
  const root = makeTypeScriptProject(t);
  writeFileSync(join(root, '.oxlintrc.json'), '{"existing": true}\n');

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => error instanceof HarnessError && error.code === 'init-conflict',
  );
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), false);
});

test('init preserves an existing Git hooksPath and reports a conflict', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('git is not available');
    return;
  }

  const root = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  mkdirSync(join(root, '.husky'), { recursive: true });
  writeFileSync(join(root, '.husky', 'pre-commit'), 'existing hook\n');
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: root, stdio: 'ignore' });

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => hasErrorCode(error, 'hooks-conflict'),
  );

  const hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(hooksPath, '.husky');
  assert.equal(readFileSync(join(root, '.husky', 'pre-commit'), 'utf8'), 'existing hook\n');
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), false);

  const result = initializeProject(root, { installHooks: false });
  assert.equal(result.hooks.installed, false);
  assert.equal(readFileSync(join(root, '.husky', 'pre-commit'), 'utf8'), 'existing hook\n');
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );
  assert.equal(readManifest(root).hooks?.installed, false);
});

test('constraint selection limits files, stages, packages, and reports preset', (t) => {
  const root = makeTypeScriptProject(t);
  const { projectPlan } = buildProjectPlan(root, { constraints: ['ts/typecheck'] });

  assert.deepEqual(
    projectPlan.constraints.map((constraint) => constraint.id),
    ['ts/typecheck'],
  );
  assert.equal(projectPlan.preset, 'custom');
  assert.deepEqual(projectPlan.requiredPackages, ['typescript@^6.0.3', '@types/node']);
  const paths = projectPlan.files.map((file) => file.path);
  assert.equal(paths.includes('tsconfig.json'), true);
  assert.equal(paths.includes('.githooks/pre-push'), true);
  assert.equal(paths.includes('.github/workflows/ci.yml'), true);
  assert.equal(paths.includes('.githooks/pre-commit'), false);
  assert.equal(paths.includes('.oxlintrc.json'), false);

  const result = initializeProject(root, { constraints: ['ts/typecheck'] });
  assert.deepEqual(result.constraints, ['ts/typecheck']);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);

  const prePush = readFileSync(join(root, '.githooks', 'pre-push'), 'utf8');
  const ciContent = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(prePush.includes('tsc --noEmit'), true);
  assert.equal(prePush.includes('vitest'), false);
  assert.equal(ciContent.includes('tsc --noEmit'), true);
  assert.equal(ciContent.includes('oxlint'), false);
  assert.equal(ciContent.includes('branches: [main]'), false);

  const report = auditProject(root);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);

  const root2 = makeTypeScriptProject(t);
  assert.throws(
    () => buildProjectPlan(root2, { constraints: ['ts/unknown'] }),
    (error: unknown) => hasErrorCode(error, 'unknown-constraint'),
  );
  assert.throws(
    () => buildProjectPlan(root2, { constraints: ['ts/lint'], exclude: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'constraint-selection-empty'),
  );
  assert.throws(
    () => buildProjectPlan(root2, { constraints: ['ts/lint'], report: ['ts/typecheck'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-report-constraint'),
  );
});

test('report mode renders non-blocking wiring and audit enforces mode semantics', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, {
    constraints: ['ts/lint', 'ts/typecheck'],
    report: ['ts/lint'],
  });

  const manifest = readManifest(root);
  assert.equal(manifest.constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');
  assert.equal(manifest.constraints.find((c) => c.id === 'ts/typecheck')?.mode, 'enforce');

  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  const hookOriginal = readFileSync(hookPath, 'utf8');
  const ciOriginal = readFileSync(ciPath, 'utf8');
  assert.equal(hookOriginal.includes('pnpm exec oxlint . || true'), true);
  assert.equal(
    ciOriginal.includes('      - run: pnpm exec oxlint .\n        continue-on-error: true'),
    true,
  );
  assert.equal(auditProject(root).summary.errors, 0);

  writeFileSync(hookPath, hookOriginal.replace('pnpm exec oxlint . || true', 'pnpm exec oxlint .'));
  let report = auditProject(root);
  assert.equal(
    report.findings.some((f) => f.code === 'wiring-not-found' && f.constraintId === 'ts/lint'),
    true,
  );

  writeFileSync(hookPath, hookOriginal);
  writeFileSync(ciPath, ciOriginal.replace('        continue-on-error: true\n', ''));
  report = auditProject(root);
  assert.equal(
    report.findings.some((f) => f.code === 'wiring-not-found' && f.constraintId === 'ts/lint'),
    true,
  );

  writeFileSync(
    ciPath,
    ciOriginal.replace(
      '      - run: pnpm exec tsc --noEmit\n',
      '      - run: pnpm exec tsc --noEmit\n        continue-on-error: true\n',
    ),
  );
  report = auditProject(root);
  assert.equal(
    report.findings.some((f) => f.code === 'wiring-not-found' && f.constraintId === 'ts/typecheck'),
    true,
  );
});

test('init --adopt preserves conflicting files as manual and plan respects manifest', (t) => {
  const root = makeTypeScriptProject(t);
  const customPrettier = '{"singleQuote": false}\n';
  writeFileSync(join(root, '.prettierrc.json'), customPrettier);

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => hasErrorCode(error, 'init-conflict'),
  );

  const result = initializeProject(root, { adopt: true });
  assert.deepEqual(result.adopted, ['.prettierrc.json']);
  assert.equal(result.files.includes('.prettierrc.json'), false);
  assert.equal(readFileSync(join(root, '.prettierrc.json'), 'utf8'), customPrettier);

  const manifest = readManifest(root);
  const adoptedEntry = manifest.files.find((file) => file.path === '.prettierrc.json');
  assert.equal(adoptedEntry?.ownership, 'manual');
  assert.equal(adoptedEntry?.sha256, sha256(customPrettier));
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(auditProject(root).summary.warnings, 0);

  const afterPlan = buildProjectPlan(root).projectPlan;
  assert.equal(afterPlan.initialized, true);
  assert.equal(afterPlan.conflicts.length, 0);
  assert.equal(
    afterPlan.files.every((file) => file.action === 'skip' && file.tracked),
    true,
  );
  assert.equal(
    afterPlan.files.find((file) => file.path === '.prettierrc.json')?.ownership,
    'manual',
  );

  writeFileSync(join(root, '.prettierrc.json'), '{"singleQuote": true}\n');
  const modified = auditProject(root).findings.find(
    (f) => f.code === 'file-modified' && f.path === '.prettierrc.json',
  );
  assert.equal(modified?.severity, 'info');
});

test('init --adopt records expected mode for hooks without chmodding them and audits exec bits', (t) => {
  const executableRoot = makeTypeScriptProject(t);
  mkdirSync(join(executableRoot, '.githooks'), { recursive: true });
  const executableHook = join(executableRoot, '.githooks', 'pre-commit');
  writeFileSync(executableHook, '#!/bin/sh\npnpm exec oxlint .\n');
  chmodSync(executableHook, 0o755);

  initializeProject(executableRoot, { constraints: ['ts/lint'], adopt: true });
  const executableEntry = readManifest(executableRoot).files.find(
    (file) => file.path === '.githooks/pre-commit',
  );
  assert.equal(executableEntry?.ownership, 'manual');
  assert.equal(executableEntry?.mode, 0o755);
  assert.equal(statSync(executableHook).mode & 0o777, 0o755);
  assert.equal(
    auditProject(executableRoot).findings.some(
      (finding) => finding.code === 'file-mode-mismatch' && finding.path === '.githooks/pre-commit',
    ),
    false,
  );

  const nonExecutableRoot = makeTypeScriptProject(t);
  mkdirSync(join(nonExecutableRoot, '.githooks'), { recursive: true });
  const nonExecutableHook = join(nonExecutableRoot, '.githooks', 'pre-commit');
  writeFileSync(nonExecutableHook, '#!/bin/sh\npnpm exec oxlint .\n');
  chmodSync(nonExecutableHook, 0o644);

  initializeProject(nonExecutableRoot, { constraints: ['ts/lint'], adopt: true });
  assert.equal(statSync(nonExecutableHook).mode & 0o777, 0o644);
  assert.equal(
    readManifest(nonExecutableRoot).files.find((file) => file.path === '.githooks/pre-commit')
      ?.mode,
    0o755,
  );
  assert.equal(
    auditProject(nonExecutableRoot).findings.some(
      (finding) => finding.code === 'file-mode-mismatch' && finding.path === '.githooks/pre-commit',
    ),
    true,
  );
});
