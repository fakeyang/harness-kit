import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../src/app/audit.ts';
import { applyResolve, planResolve } from '../src/app/resolve.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { initializeProject } from '../src/app/init.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest } from '../src/core/manifest.ts';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import type { ConstraintDefinition, TemplateDefinition } from '../src/core/types.ts';
import { hasErrorCode, makeTypeScriptProject, PROJECT_ROOT } from './helpers.ts';

test('add dry-runs, applies constraint subsets with report mode, and preserves existing wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'] });
  const beforeManifestRaw = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');

  const plan = planAdd(root, { constraints: ['ts/format', 'ts/lint'], report: ['ts/format'] });
  assert.deepEqual(plan.added, ['ts/lint', 'ts/format']);
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), beforeManifestRaw);
  assert.deepEqual(plan.missingPackages, []);

  const applied = applyAdd(plan);
  assert.equal(applied.audit.summary.errors, 0, JSON.stringify(applied.audit.findings));
  assert.equal(applied.audit.summary.warnings, 1);
  assert.equal(
    applied.audit.findings.some(
      (finding) => finding.code === 'report-mode' && finding.constraintId === 'ts/format',
    ),
    true,
  );

  const manifest = readManifest(root);
  assert.deepEqual(
    manifest.constraints.map((c) => `${c.id}:${c.mode}`),
    ['ts/typecheck:enforce', 'ts/lint:enforce', 'ts/format:report'],
  );
  assert.equal(manifest.preset, 'custom');

  const preCommit = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(preCommit.includes('pnpm exec oxlint .'), true);
  assert.equal(preCommit.includes('pnpm exec prettier --check . || true'), true);
  assert.equal(preCommit.includes('tsc'), false);
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(ci.includes('tsc --noEmit'), true);
  assert.equal(ci.includes('oxlint .'), true);
  assert.equal(ci.includes('prettier --check .'), true);
  assert.equal(ci.includes('continue-on-error: true'), true);
});

test('add reaches minimal preset, updates shared files without duplicating manifest entries, and validates input', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/test'] });
  const plan = planAdd(root, {
    constraints: [
      'ts/lint',
      'ts/format',
      'ts/typecheck',
      'ts/coverage',
      'ts/no-empty-catch',
      'repo/agents-md',
    ],
  });
  applyAdd(plan);

  const manifest = readManifest(root);
  assert.equal(manifest.constraints.length, 7);
  assert.equal(manifest.preset, 'minimal');
  assert.equal(manifest.files.filter((file) => file.path === 'vitest.config.ts').length, 1);
  assert.equal(existsSync(join(root, 'vitest.config.ts')), true);
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(auditProject(root).summary.warnings, 0);

  assert.throws(
    () => planAdd(root, { constraints: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'constraint-already-selected'),
  );
  assert.throws(
    () => planAdd(root, { constraints: ['ts/unknown'] }),
    (error: unknown) => hasErrorCode(error, 'unknown-constraint'),
  );
  assert.throws(
    () => planAdd(root, { constraints: ['ts/lint'], report: ['ts/test'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-report-constraint'),
  );
  assert.throws(
    () => planAdd(root, { constraints: [] }),
    (error: unknown) => hasErrorCode(error, 'constraint-selection-required'),
  );
});

test('add reports missing packages excluding already declared ones', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'] });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  pkg.devDependencies = { typescript: '^6.0.3', '@types/node': '^26.0.0' };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

  const plan = planAdd(root, { constraints: ['ts/lint', 'ts/coverage'] });
  assert.deepEqual(plan.missingPackages, ['oxlint', 'vitest', '@vitest/coverage-v8']);
  assert.equal(plan.installCommand, 'pnpm add -D oxlint vitest @vitest/coverage-v8');
});

test('add handles untracked conflicts, adopt, and locally modified shared hooks atomically', (t) => {
  const root = makeTypeScriptProject(t);
  writeFileSync(join(root, '.oxlintrc.json'), '{"custom": true}\n');
  initializeProject(root, { constraints: ['ts/typecheck'] });

  const before = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');
  assert.throws(
    () => planAdd(root, { constraints: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'add-conflict'),
  );
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), before);
  assert.equal(existsSync(join(root, '.harness', 'fixtures', 'lint', 'good.ts')), false);

  const adoptPlan = planAdd(root, { constraints: ['ts/lint'], adopt: true });
  applyAdd(adoptPlan);
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), '{"custom": true}\n');
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.oxlintrc.json')?.ownership,
    'manual',
  );

  const hookRoot = makeTypeScriptProject(t);
  initializeProject(hookRoot, { constraints: ['ts/lint'] });
  const hookPath = join(hookRoot, '.githooks', 'pre-commit');
  const edited = `${readFileSync(hookPath, 'utf8')}# local customization\n`;
  writeFileSync(hookPath, edited);
  const manifestBefore = readFileSync(join(hookRoot, '.harness', 'manifest.json'), 'utf8');

  assert.throws(
    () => planAdd(hookRoot, { constraints: ['ts/format'] }),
    (error: unknown) => hasErrorCode(error, 'add-conflict'),
  );
  assert.equal(readFileSync(hookPath, 'utf8'), edited);
  assert.equal(readFileSync(join(hookRoot, '.harness', 'manifest.json'), 'utf8'), manifestBefore);
  assert.equal(existsSync(join(hookRoot, '.prettierrc.json')), false);
});

test('add activates newly introduced local hooks in a git repository', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('git is not available');
    return;
  }
  const root = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: root });
  initializeProject(root, { constraints: ['ts/coverage'] });
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);

  const plan = planAdd(root, { constraints: ['ts/lint'] });
  applyAdd(plan);
  const manifest = readManifest(root);
  assert.equal(manifest.hooks?.installed, true);
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.githooks',
  );
  assert.equal(auditProject(root).summary.errors, 0);
});

test('add refuses a conflicting core.hooksPath left from init --no-hooks unless --no-hooks is passed', (t) => {
  const root = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: root, stdio: 'ignore' });
  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });

  const beforeManifest = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');
  assert.throws(
    () => planAdd(root, { constraints: ['ts/format'] }),
    (error: unknown) => hasErrorCode(error, 'hooks-conflict'),
  );
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), beforeManifest);
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );

  const plan = planAdd(root, { constraints: ['ts/format'], installHooks: false });
  applyAdd(plan, { installHooks: false });
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );
});

test('add aborts on a missing non-managed stage file without writing the manifest', (t) => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'name: custom\n');
  initializeProject(root, { constraints: ['ts/lint'], adopt: true });

  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  unlinkSync(ciPath);
  const beforeManifest = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');

  assert.throws(
    () => planAdd(root, { constraints: ['ts/coverage'] }),
    (error: unknown) => hasErrorCode(error, 'add-conflict'),
  );
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), beforeManifest);
  assert.equal(existsSync(ciPath), false);
  assert.equal(existsSync(join(root, '.harness', 'fixtures', 'coverage-gate', 'good.ts')), false);
});

test('add --adopt records expected hook mode and preserves existing permissions', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'] });
  mkdirSync(join(root, '.githooks'), { recursive: true });
  const hookPath = join(root, '.githooks', 'pre-commit');
  writeFileSync(hookPath, '#!/bin/sh\npnpm exec oxlint .\n');
  chmodSync(hookPath, 0o755);

  const plan = planAdd(root, { constraints: ['ts/lint'], adopt: true });
  applyAdd(plan);

  assert.equal(statSync(hookPath).mode & 0o777, 0o755);
  const entry = readManifest(root).files.find((file) => file.path === '.githooks/pre-commit');
  assert.equal(entry?.ownership, 'manual');
  assert.equal(entry?.mode, 0o755);
  assert.equal(
    auditProject(root).findings.some(
      (finding) => finding.code === 'file-mode-mismatch' && finding.path === entry?.path,
    ),
    false,
  );
});

test('retire deletes only unmodified exclusive managed files, updates hooks/CI, and reports unused packages', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const beforeRetire = readFileSync(join(root, '.oxlintrc.json'), 'utf8');

  const dryRun = planRetire(root, { constraints: ['ts/lint'] });
  assert.equal(existsSync(join(root, '.oxlintrc.json')), true);
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), beforeRetire);
  assert.deepEqual(dryRun.removedPackages, ['oxlint']);
  assert.ok(dryRun.removed.includes('.oxlintrc.json'));
  assert.equal(dryRun.removed.includes('tsconfig.json'), false);

  const applied = applyRetire(dryRun);
  assert.equal(applied.audit.summary.errors, 0, JSON.stringify(applied.audit.findings));
  assert.equal(applied.audit.summary.warnings, 0, JSON.stringify(applied.audit.findings));
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(existsSync(join(root, '.harness', 'fixtures', 'lint')), false);
  assert.equal(existsSync(join(root, '.prettierrc.json')), true);

  const hook = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(hook.includes('oxlint'), false);
  assert.equal(hook.includes('prettier --check .'), true);
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(ci.includes('oxlint'), false);
  assert.equal(ci.includes('tsc --noEmit'), true);

  const manifest = readManifest(root);
  assert.equal(manifest.constraints.length, 6);
  assert.equal(
    manifest.constraints.some((c) => c.id === 'ts/lint'),
    false,
  );
  assert.equal(manifest.preset, 'custom');
});

test('retire keeps shared files, leaves seeded and modified files untracked, and handles empty result', (t) => {
  const sharedRoot = makeTypeScriptProject(t);
  initializeProject(sharedRoot);
  applyRetire(planRetire(sharedRoot, { constraints: ['ts/coverage'] }));
  assert.equal(existsSync(join(sharedRoot, 'vitest.config.ts')), true);
  assert.equal(auditProject(sharedRoot).summary.errors, 0);
  assert.equal(auditProject(sharedRoot).summary.warnings, 0);

  const leftRoot = makeTypeScriptProject(t);
  initializeProject(leftRoot);
  writeFileSync(join(leftRoot, '.oxlintrc.json'), '{"modified": true}\n');
  const leftPlan = planRetire(leftRoot, { constraints: ['ts/lint', 'ts/typecheck'] });
  const leftApplied = applyRetire(leftPlan);
  assert.equal(existsSync(join(leftRoot, '.oxlintrc.json')), true);
  assert.equal(existsSync(join(leftRoot, 'tsconfig.json')), true);
  assert.equal(
    leftApplied.left
      .map((item) => item.path)
      .sort()
      .join(','),
    '.oxlintrc.json,tsconfig.json',
  );
  const leftManifest = readManifest(leftRoot);
  assert.equal(
    leftManifest.files.some(
      (file) => file.path === '.oxlintrc.json' || file.path === 'tsconfig.json',
    ),
    false,
  );
  assert.equal(leftApplied.audit.summary.errors, 0);

  const emptyRoot = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: emptyRoot });
  initializeProject(emptyRoot, { constraints: ['ts/lint'] });
  assert.equal(existsSync(join(emptyRoot, '.githooks', 'pre-commit')), true);
  const allGone = applyRetire(planRetire(emptyRoot, { constraints: ['ts/lint'] }));
  assert.equal(existsSync(join(emptyRoot, '.githooks', 'pre-commit')), false);
  assert.equal(existsSync(join(emptyRoot, '.github', 'workflows', 'ci.yml')), false);
  assert.equal(allGone.manifest.constraints.length, 0);
  assert.equal(allGone.manifest.files.length, 0);
  assert.equal(allGone.manifest.hooks, undefined);
  assert.equal(allGone.audit.summary.errors, 0);
  assert.equal(allGone.audit.summary.warnings, 0);
  assert.equal(existsSync(join(emptyRoot, '.githooks')), false);

  assert.throws(
    () => planRetire(emptyRoot, { constraints: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'constraint-not-selected'),
  );
  assert.throws(
    () => planRetire(emptyRoot, { constraints: [] }),
    (error: unknown) => hasErrorCode(error, 'constraint-selection-required'),
  );
});

test('retire merge sidecars for modified hooks resolve cleanly and preflight failures write nothing', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const hookPath = join(root, '.githooks', 'pre-commit');
  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}# keep my note\n`);
  const modifiedHookSha = sha256(readFileSync(hookPath, 'utf8'));

  const plan = planRetire(root, { constraints: ['ts/lint'] });
  const applied = applyRetire(plan);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.githooks/pre-commit')
      ?.pendingMergeTargetSha256,
    modifiedHookSha,
  );
  assert.equal(readFileSync(hookPath, 'utf8').includes('oxlint'), true);
  assert.equal(readFileSync(`${hookPath}.new`, 'utf8').includes('oxlint'), false);
  assert.equal(applied.audit.summary.errors, 0);
  assert.equal(
    applied.audit.findings.some(
      (f) => f.code === 'merge-pending' && f.path === '.githooks/pre-commit',
    ),
    true,
  );

  const freshPlan = planRetire(root, { constraints: ['ts/test'] });
  const manifestPath = join(root, '.harness', 'manifest.json');
  writeFileSync(manifestPath, `${readFileSync(manifestPath, 'utf8')}\n`);
  assert.throws(
    () => applyRetire(freshPlan),
    (error: unknown) => hasErrorCode(error, 'manifest-modified'),
  );
  assert.equal(existsSync(join(root, '.harness', 'fixtures', 'test', 'good.test.ts')), true);

  writeFileSync(hookPath, readFileSync(`${hookPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  assert.equal(existsSync(`${hookPath}.new`), false);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.githooks/pre-commit')
      ?.pendingMergeTargetSha256,
    undefined,
  );
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(auditProject(root).summary.warnings, 0);
});

test('applyAdd preflights core.hooksPath changes after planning before writing any files', (t) => {
  const root = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  initializeProject(root, { constraints: ['ts/coverage'] });

  const plan = planAdd(root, { constraints: ['ts/lint'] });
  assert.equal(plan.manifest.hooks?.installed, false);

  execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: root, stdio: 'ignore' });
  const manifestPath = join(root, '.harness', 'manifest.json');
  const beforeManifest = readFileSync(manifestPath, 'utf8');
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);

  assert.throws(
    () => applyAdd(plan),
    (error: unknown) => hasErrorCode(error, 'hooks-conflict'),
  );
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );
  assert.equal(readFileSync(manifestPath, 'utf8'), beforeManifest);
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);
  assert.equal(plan.manifest.hooks?.installed, false);

  const noHooksPlan = planAdd(root, { constraints: ['ts/lint'], installHooks: false });
  applyAdd(noHooksPlan, { installHooks: false });
  assert.equal(noHooksPlan.manifest.hooks?.installed, false);
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );

  const cleanRoot = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: cleanRoot, stdio: 'ignore' });
  initializeProject(cleanRoot, { constraints: ['ts/coverage'] });
  const cleanPlan = planAdd(cleanRoot, { constraints: ['ts/lint'] });
  assert.equal(cleanPlan.manifest.hooks?.installed, false);
  const applied = applyAdd(cleanPlan);
  assert.equal(cleanPlan.manifest.hooks?.installed, false);
  assert.equal(applied.manifest.hooks?.installed, true);
  assert.equal(readManifest(cleanRoot).hooks?.installed, true);
});

test('applyAdd honors planAdd installHooks: false without repeating it at apply time', (t) => {
  const huskyRoot = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: huskyRoot, stdio: 'ignore' });
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], {
    cwd: huskyRoot,
    stdio: 'ignore',
  });
  initializeProject(huskyRoot, { constraints: ['ts/coverage'], installHooks: false });

  const huskyPlan = planAdd(huskyRoot, { constraints: ['ts/lint'], installHooks: false });
  assert.equal(huskyPlan.installHooks, false);
  const huskyResult = applyAdd(huskyPlan);
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: huskyRoot,
      encoding: 'utf8',
    }).trim(),
    '.husky',
  );
  assert.equal(huskyResult.manifest.hooks?.installed, false);
  assert.equal(huskyPlan.manifest.hooks?.installed, false);
  assert.equal(readManifest(huskyRoot).hooks?.installed, false);

  const unsetRoot = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: unsetRoot, stdio: 'ignore' });
  initializeProject(unsetRoot, { constraints: ['ts/coverage'], installHooks: false });

  const unsetPlan = planAdd(unsetRoot, { constraints: ['ts/lint'], installHooks: false });
  assert.equal(unsetPlan.installHooks, false);
  const unsetResult = applyAdd(unsetPlan);
  const hooksPath = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: unsetRoot,
    encoding: 'utf8',
  });
  assert.equal(hooksPath.status, 1);
  assert.equal(unsetResult.manifest.hooks?.installed, false);
  assert.equal(unsetPlan.manifest.hooks?.installed, false);
  assert.equal(readManifest(unsetRoot).hooks?.installed, false);

  const overrideRoot = makeTypeScriptProject(t);
  execFileSync('git', ['init', '-q'], { cwd: overrideRoot, stdio: 'ignore' });
  initializeProject(overrideRoot, { constraints: ['ts/coverage'], installHooks: false });

  const overridePlan = planAdd(overrideRoot, {
    constraints: ['ts/lint'],
    installHooks: false,
  });
  const overrideResult = applyAdd(overridePlan, { installHooks: true });
  assert.equal(
    execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: overrideRoot,
      encoding: 'utf8',
    }).trim(),
    '.githooks',
  );
  assert.equal(overrideResult.manifest.hooks?.installed, true);
  assert.equal(readManifest(overrideRoot).hooks?.installed, true);
  assert.equal(overridePlan.manifest.hooks?.installed, false);
});

test('add refuses stage files with unresolved .new sidecars until sidecars are resolved', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint'], report: ['ts/lint'] });
  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}# local edit\n`);
  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  assert.equal(existsSync(`${hookPath}.new`), true);
  assert.equal(existsSync(`${ciPath}.new`), true);
  const pendingLint = readManifest(root).constraints[0];
  assert.equal(pendingLint?.mode, 'report');
  assert.equal(pendingLint?.pendingMode, 'enforce');

  const ciBefore = readFileSync(ciPath, 'utf8');
  const ciSidecarBefore = readFileSync(`${ciPath}.new`, 'utf8');
  const manifestBefore = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');
  assert.throws(
    () => planAdd(root, { constraints: ['ts/coverage'], installHooks: false }),
    (error: unknown) => hasErrorCode(error, 'add-conflict'),
  );
  assert.equal(readFileSync(ciPath, 'utf8'), ciBefore);
  assert.equal(readFileSync(`${ciPath}.new`, 'utf8'), ciSidecarBefore);
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), manifestBefore);

  writeFileSync(hookPath, readFileSync(`${hookPath}.new`, 'utf8'));
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');

  const applied = applyAdd(planAdd(root, { constraints: ['ts/coverage'], installHooks: false }));
  assert.equal(readFileSync(ciPath, 'utf8').includes('vitest run --coverage'), true);
  assert.deepEqual(applied.audit.summary, { errors: 0, warnings: 0, info: 0 });
});

test('retire leaves targets and conflicting .new sidecars untouched until sidecars are resolved', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint', 'ts/format'] });
  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}# local edit\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/lint'] }));
  assert.equal(existsSync(`${hookPath}.new`), true);
  assert.equal(existsSync(`${ciPath}.new`), true);

  const beforeManifest = readManifest(root);
  const trackedPaths = ['.githooks/pre-commit', '.github/workflows/ci.yml'];
  const beforeEntries = beforeManifest.files.filter((file) => trackedPaths.includes(file.path));
  const diskSnapshot = new Map(
    trackedPaths.flatMap((path) => [
      [path, readFileSync(join(root, path), 'utf8')],
      [`${path}.new`, readFileSync(join(root, `${path}.new`), 'utf8')],
    ]),
  );

  const plan = planRetire(root, { constraints: ['ts/format'] });
  assert.equal(
    plan.changes.some((change) => trackedPaths.includes(change.path)),
    false,
  );
  for (const path of trackedPaths) {
    const notice = plan.notices.find((item) => item.path === path && item.kind === 'merge-sidecar');
    assert.ok(notice, `expected merge-sidecar notice for ${path}`);
    assert.equal(notice.message.includes('Resolve the existing sidecar first'), true);
  }

  const applied = applyRetire(plan);
  assert.equal(applied.audit.summary.errors, 0, JSON.stringify(applied.audit.findings));
  assert.equal(
    applied.audit.findings.some((finding) => finding.code === 'wiring-not-found'),
    false,
  );
  for (const [path, content] of diskSnapshot) {
    assert.equal(readFileSync(join(root, path), 'utf8'), content);
  }
  const afterManifest = readManifest(root);
  assert.equal(
    afterManifest.constraints.some((c) => c.id === 'ts/format'),
    false,
  );
  const lintAfter = afterManifest.constraints.find((c) => c.id === 'ts/lint');
  assert.equal(lintAfter?.mode, 'enforce');
  assert.equal(lintAfter?.pendingMode, 'report');
  for (const beforeEntry of beforeEntries) {
    const afterEntry = afterManifest.files.find((file) => file.path === beforeEntry.path);
    assert.equal(afterEntry?.sha256, beforeEntry.sha256);
    assert.equal(afterEntry?.pendingMergeTargetSha256, beforeEntry.pendingMergeTargetSha256);
  }

  writeFileSync(hookPath, readFileSync(`${hookPath}.new`, 'utf8'));
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  assert.equal(auditProject(root).summary.errors, 0);
});

test('retire cleanly re-rendering a pendingMode constraint stage preserves its merged pendingMode wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck', 'ts/test'] });
  const prePushPath = join(root, '.githooks', 'pre-push');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(ciPath, `${readFileSync(ciPath, 'utf8')}# local ci note\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/typecheck'] }));
  writeFileSync(prePushPath, readFileSync(`${prePushPath}.new`, 'utf8'));
  applyResolve(planResolve(root, { paths: ['.githooks/pre-push'] }));
  assert.equal(existsSync(`${prePushPath}.new`), false);
  assert.equal(existsSync(`${ciPath}.new`), true);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.githooks/pre-push')?.sha256,
    sha256(readFileSync(prePushPath, 'utf8')),
  );

  const applied = applyRetire(planRetire(root, { constraints: ['ts/test'] }));
  assert.equal(applied.audit.summary.errors > 0, true);
  const prePushContent = readFileSync(prePushPath, 'utf8');
  assert.equal(prePushContent.includes('tsc --noEmit || true'), true);
  assert.equal(prePushContent.includes('vitest run'), false);

  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  const typecheck = readManifest(root).constraints.find((c) => c.id === 'ts/typecheck');
  assert.equal(typecheck?.mode, 'report');
  assert.equal(typecheck?.pendingMode, undefined);
  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
});

interface LegacySeedSpec {
  id: string;
  files: Array<{ path: string; templateId: string; ownership: 'seeded' | 'managed' }>;
  packages?: string[];
}

function seedViaLegacyAdapter(
  t: TestContext,
  root: string,
  specs: LegacySeedSpec[],
  keepTemplateIds: ReadonlySet<string> = new Set<string>(),
): void {
  const adapter = typescriptAdapter;
  const origCatalog = adapter.catalogConstraints.bind(adapter);
  const origBuildPlan = adapter.buildPlan.bind(adapter);
  const origTemplate = adapter.template.bind(adapter);

  const templates: TemplateDefinition[] = specs.flatMap((spec) =>
    spec.files.map((file) => ({
      id: file.templateId,
      version: 1,
      description: 'Legacy template for retire regression test',
      render: () => `legacy template bytes for ${file.path}\n`,
    })),
  );
  const templateById = new Map(templates.map((tpl) => [tpl.id, tpl]));
  const keptTemplates = templates.filter((tpl) => keepTemplateIds.has(tpl.id));

  const legacyDefs: ConstraintDefinition[] = specs.map((spec) => {
    const paths = spec.files.map((f) => f.path);
    return {
      id: spec.id,
      title: 'Legacy removed constraint',
      description: 'Simulates a constraint present in manifest from an older catalog.',
      category: 'test',
      stages: [],
      mode: 'enforce',
      checkCommand: ['node', paths[0]!],
      remediation: 'Retire this removed constraint.',
      selftest: {
        mode: 'fixture',
        command: ['node', paths[0]!],
        positiveArgs: [paths[0]!],
        negativeArgs: [paths[1]!],
        negativeMustContain: 'legacy expected failure',
      },
      files: paths,
      packages: spec.packages ?? [],
    };
  });
  const specById = new Map(specs.map((s) => [s.id, s]));

  const restoreAll = (): void => {
    adapter.catalogConstraints = origCatalog;
    adapter.buildPlan = origBuildPlan;
    adapter.template = origTemplate;
  };
  t.after(restoreAll);

  adapter.catalogConstraints = (facts) => [...origCatalog(facts), ...legacyDefs];
  adapter.template = (id) => templateById.get(id) ?? origTemplate(id);
  adapter.buildPlan = (facts, selection) => {
    const ids = selection?.constraints ?? [];
    const selectedSpecs = specs.filter((s) => ids.includes(s.id));
    if (selectedSpecs.length === 0) return origBuildPlan(facts, selection);
    const realIds = ids.filter((id) => !specById.has(id));
    const base =
      realIds.length > 0
        ? origBuildPlan(facts, { ...selection, constraints: realIds })
        : { constraints: [], files: [], requiredPackages: [], preset: 'custom' };
    const chosenDefs = legacyDefs.filter((d) => selectedSpecs.some((s) => s.id === d.id));
    const chosenFiles = selectedSpecs.flatMap((s) => s.files).map((f) => ({ ...f }));
    return {
      constraints: [...base.constraints, ...chosenDefs],
      files: [...base.files, ...chosenFiles],
      requiredPackages: [...base.requiredPackages, ...chosenDefs.flatMap((d) => d.packages)],
      preset: 'custom',
    };
  };

  applyAdd(
    planAdd(root, {
      constraints: specs.map((s) => s.id),
      installHooks: false,
    }),
  );

  // Restore real catalog/templates (optionally retaining selected template definitions only).
  adapter.catalogConstraints = origCatalog;
  adapter.buildPlan = origBuildPlan;
  adapter.template = (id) => keptTemplates.find((tpl) => tpl.id === id) ?? origTemplate(id);
}

const LEGACY_PLAYWRIGHT_FILES = [
  {
    path: 'playwright.harness.config.ts',
    templateId: 'ts/playwright-harness-config',
    ownership: 'seeded',
  },
  { path: 'e2e/example.spec.ts', templateId: 'ts/playwright-example-spec', ownership: 'seeded' },
  {
    path: '.harness/fixtures/playwright/playwright.config.ts',
    templateId: 'ts/playwright-fixture-config',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/server.mjs',
    templateId: 'ts/playwright-fixture-server',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/good.spec.ts',
    templateId: 'ts/playwright-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/bad.spec.ts',
    templateId: 'ts/playwright-fixture-bad',
    ownership: 'managed',
  },
] as const;

function seedLegacyPlaywright(root: string, t: TestContext): Map<string, Buffer> {
  initializeProject(root, { installHooks: false });
  seedViaLegacyAdapter(t, root, [
    {
      id: 'ts/playwright-evaluation',
      files: LEGACY_PLAYWRIGHT_FILES.map((f) => ({ ...f })),
      packages: ['@playwright/test'],
    },
  ]);
  const manifest = readManifest(root);
  assert.equal(
    manifest.constraints.some((c) => c.id === 'ts/playwright-evaluation'),
    true,
  );
  assert.equal(manifest.files.length, 34 + LEGACY_PLAYWRIGHT_FILES.length);
  const bytes = new Map<string, Buffer>();
  for (const file of LEGACY_PLAYWRIGHT_FILES) {
    bytes.set(file.path, readFileSync(join(root, file.path)));
  }
  return bytes;
}

test('retire cleans a removed catalog constraint via applyRetire and CLI: untracks missing-template files, keeps bytes, clean audit, exit 0', (t) => {
  const root = makeTypeScriptProject(t);
  const beforeBytes = seedLegacyPlaywright(root, t);

  const upgrade = planUpgrade(root);
  assert.equal(
    upgrade.notices.some(
      (n) => n.kind === 'constraint-removed' && n.constraintId === 'ts/playwright-evaluation',
    ),
    true,
  );
  const auditBefore = auditProject(root);
  assert.equal(
    auditBefore.findings.some((f) => f.code === 'template-missing'),
    true,
  );

  const dry = planRetire(root, { constraints: ['ts/playwright-evaluation'] });
  assert.deepEqual(dry.removed, []);
  assert.deepEqual(dry.removedPackages, []);
  for (const file of LEGACY_PLAYWRIGHT_FILES) {
    assert.equal(
      dry.left.some((l) => l.path === file.path),
      true,
      file.path,
    );
    assert.equal(
      dry.changes.some((c) => c.path === file.path),
      false,
      `no file change planned for missing-template file ${file.path}`,
    );
  }

  const applied = applyRetire(dry);
  assert.equal(applied.audit.summary.errors, 0, JSON.stringify(applied.audit.findings));
  assert.equal(applied.audit.summary.warnings, 0);
  assert.deepEqual(
    applied.audit.findings.filter(
      (f) => f.code === 'template-missing' || f.code === 'file-missing',
    ),
    [],
  );
  const after = readManifest(root);
  assert.equal(after.preset, 'minimal');
  assert.equal(after.constraints.length, 7);
  assert.equal(
    after.constraints.some((c) => c.id === 'ts/playwright-evaluation'),
    false,
  );
  for (const file of LEGACY_PLAYWRIGHT_FILES) {
    assert.equal(
      after.files.some((f) => f.path === file.path),
      false,
      `untracked: ${file.path}`,
    );
    assert.equal(
      Buffer.compare(readFileSync(join(root, file.path)), beforeBytes.get(file.path)!) === 0,
      true,
      `bytes unchanged on disk: ${file.path}`,
    );
  }

  // Real CLI exit code check on a second project seeded through the tool path.
  const cliRoot = makeTypeScriptProject(t);
  const cliBytes = seedLegacyPlaywright(cliRoot, t);
  const cliResult = spawnSync(
    process.execPath,
    [
      join(PROJECT_ROOT, 'src', 'cli', 'main.ts'),
      'retire',
      '--root',
      cliRoot,
      '--constraints',
      'ts/playwright-evaluation',
      '--apply',
      '--json',
    ],
    { cwd: PROJECT_ROOT, encoding: 'utf8' },
  );
  assert.equal(cliResult.status, 0, `${cliResult.stdout}\n${cliResult.stderr}`);
  const cliJson = JSON.parse(cliResult.stdout) as {
    applied: { audit: { summary: { errors: number } } } | null;
  };
  assert.equal(cliJson.applied?.audit.summary.errors, 0);
  const cliManifest = readManifest(cliRoot);
  assert.equal(cliManifest.constraints.length, 7);
  assert.equal(
    cliManifest.files.some((f) => LEGACY_PLAYWRIGHT_FILES.some((legacy) => legacy.path === f.path)),
    false,
  );
  for (const [path, content] of cliBytes) {
    assert.equal(Buffer.compare(readFileSync(join(cliRoot, path)), content) === 0, true);
  }
});

test('retire missing-template files keeps multiple files on disk, but keeps known-template non-stage files conservatively', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  const keepTemplateId = 'ts/legacy-still-known-template';
  seedViaLegacyAdapter(
    t,
    root,
    [
      {
        id: 'ts/legacy-unknown-retired',
        files: [
          {
            path: 'docs/legacy-a/one.txt',
            templateId: 'ts/legacy-missing-one',
            ownership: 'managed',
          },
          {
            path: 'docs/legacy-a/two.txt',
            templateId: 'ts/legacy-missing-two',
            ownership: 'managed',
          },
          { path: 'docs/legacy-a/known.txt', templateId: keepTemplateId, ownership: 'managed' },
        ],
      },
    ],
    new Set([keepTemplateId]),
  );

  const beforeBytes = new Map(
    ['docs/legacy-a/one.txt', 'docs/legacy-a/two.txt'].map((p) => [p, readFileSync(join(root, p))]),
  );
  const applied = applyRetire(planRetire(root, { constraints: ['ts/legacy-unknown-retired'] }));
  assert.equal(applied.audit.summary.errors, 0, JSON.stringify(applied.audit.findings));
  const after = readManifest(root);
  assert.equal(
    after.constraints.some((c) => c.id === 'ts/legacy-unknown-retired'),
    false,
  );

  for (const [path, content] of beforeBytes) {
    assert.equal(existsSync(join(root, path)), true, `kept on disk: ${path}`);
    assert.equal(Buffer.compare(readFileSync(join(root, path)), content) === 0, true);
    assert.equal(
      after.files.some((f) => f.path === path),
      false,
      `untracked: ${path}`,
    );
  }
  // Non-stage file whose template still exists is kept tracked per original conservative rule.
  assert.equal(
    after.files.some((f) => f.path === 'docs/legacy-a/known.txt'),
    true,
  );
  assert.equal(existsSync(join(root, 'docs/legacy-a/known.txt')), true);
});

test('retire notes leftover untracked sidecars for missing-template targets kept on disk without deleting them', (t) => {
  const root = makeTypeScriptProject(t);
  seedLegacyPlaywright(root, t);
  const filePath = 'playwright.harness.config.ts';
  const targetBytes = readFileSync(join(root, filePath));
  const sidecarBytes = Buffer.from('distinctive untracked sidecar bytes\n');
  writeFileSync(join(root, `${filePath}.new`), sidecarBytes);

  const plan = planRetire(root, { constraints: ['ts/playwright-evaluation'] });
  assert.equal(
    plan.changes.some((change) => change.path === `${filePath}.new`),
    false,
  );
  assert.equal(
    plan.changes.some((change) => change.path === filePath && change.action === 'delete'),
    false,
  );
  const notice = plan.notices.find((n) => n.path === filePath && n.kind === 'left-in-place');
  assert.ok(notice);
  assert.equal(notice.message.includes(`${filePath}.new`), true, notice.message);
  assert.equal(notice.message.includes('also remains on disk untracked'), true, notice.message);

  const applied = applyRetire(plan);
  assert.equal(Buffer.compare(readFileSync(join(root, filePath)), targetBytes), 0);
  assert.equal(Buffer.compare(readFileSync(join(root, `${filePath}.new`)), sidecarBytes), 0);
  assert.equal(
    readManifest(root).files.some((file) => file.path === filePath),
    false,
  );
  assert.equal(applied.audit.summary.errors, 0);
  assert.equal(applied.audit.summary.warnings, 0);

  const audit = auditProject(root);
  assert.deepEqual(audit.summary, { errors: 0, warnings: 0, info: audit.summary.info });
  assert.equal(
    audit.findings.some((finding) => finding.code === 'merge-pending'),
    false,
  );
  assert.deepEqual(planResolve(root).targets, []);
  assert.throws(
    () => planResolve(root, { paths: [filePath] }),
    (error: unknown) => hasErrorCode(error, 'resolve-invalid'),
  );
});

test('retire notes leftover untracked sidecars when missing-template target is already absent on disk', (t) => {
  const root = makeTypeScriptProject(t);
  seedLegacyPlaywright(root, t);
  const filePath = '.harness/fixtures/playwright/server.mjs';
  unlinkSync(join(root, filePath));
  const sidecarBytes = Buffer.from('orphan sidecar bytes for absent target\n');
  writeFileSync(join(root, `${filePath}.new`), sidecarBytes);

  const plan = planRetire(root, { constraints: ['ts/playwright-evaluation'] });
  assert.equal(
    plan.changes.some((change) => change.path === `${filePath}.new`),
    false,
  );
  assert.equal(
    plan.changes.some(
      (change) =>
        change.path === filePath && (change.action === 'delete' || change.action === 'create'),
    ),
    false,
  );
  const notice = plan.notices.find((n) => n.path === filePath && n.kind === 'missing-file');
  assert.ok(notice);
  assert.equal(
    notice.message.includes('is already absent on disk; removed it from manifest tracking'),
    true,
  );
  assert.equal(notice.message.includes(`${filePath}.new`), true, notice.message);
  assert.equal(notice.message.includes('also remains on disk untracked'), true, notice.message);

  applyRetire(plan);
  assert.equal(existsSync(join(root, filePath)), false);
  assert.equal(Buffer.compare(readFileSync(join(root, `${filePath}.new`)), sidecarBytes), 0);
  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
  assert.equal(
    audit.findings.some((finding) => finding.code === 'merge-pending'),
    false,
  );
});

test('retire still notes existing sidecar of locally modified managed file left on disk and keeps bytes', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  const filePath = '.oxlintrc.json';
  writeFileSync(join(root, filePath), `${readFileSync(join(root, filePath), 'utf8')}\n`);
  const targetBytes = readFileSync(join(root, filePath));
  const sidecarBytes = Buffer.from('modified managed sidecar bytes\n');
  writeFileSync(join(root, `${filePath}.new`), sidecarBytes);

  const plan = planRetire(root, { constraints: ['ts/lint'] });
  const notice = plan.notices.find((n) => n.path === filePath && n.kind === 'left-in-place');
  assert.ok(notice);
  assert.equal(notice.message.includes(`note ${filePath}.new also remains`), true, notice.message);

  applyRetire(plan);
  assert.equal(Buffer.compare(readFileSync(join(root, filePath)), targetBytes), 0);
  assert.equal(Buffer.compare(readFileSync(join(root, `${filePath}.new`)), sidecarBytes), 0);
  assert.equal(
    readManifest(root).files.some((file) => file.path === filePath),
    false,
  );
});

test('retire of unknown constraint stays conservative when another unknown constraint remains selected', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  seedViaLegacyAdapter(t, root, [
    {
      id: 'ts/unknown-retired-a',
      files: [
        { path: 'docs/unknown-a/a.txt', templateId: 'ts/unknown-tpl-a1', ownership: 'managed' },
        { path: 'docs/unknown-a/b.txt', templateId: 'ts/unknown-tpl-a2', ownership: 'managed' },
      ],
    },
    {
      id: 'ts/unknown-remaining-b',
      files: [
        { path: 'docs/unknown-b/a.txt', templateId: 'ts/unknown-tpl-b1', ownership: 'managed' },
        { path: 'docs/unknown-b/b.txt', templateId: 'ts/unknown-tpl-b2', ownership: 'managed' },
      ],
    },
  ]);

  applyRetire(planRetire(root, { constraints: ['ts/unknown-retired-a'] }));
  const manifest = readManifest(root);
  assert.equal(
    manifest.constraints.some((c) => c.id === 'ts/unknown-retired-a'),
    false,
  );
  assert.equal(
    manifest.constraints.some((c) => c.id === 'ts/unknown-remaining-b'),
    true,
  );
  for (const path of [
    'docs/unknown-a/a.txt',
    'docs/unknown-a/b.txt',
    'docs/unknown-b/a.txt',
    'docs/unknown-b/b.txt',
  ]) {
    assert.equal(existsSync(join(root, path)), true, path);
    assert.equal(
      manifest.files.some((f) => f.path === path),
      true,
      `conservatively kept tracked while unknown remaining constraint exists: ${path}`,
    );
  }
});

const LEGACY_SPRINT_CONTRACT_FILES = [
  {
    path: 'scripts/check-sprint-evidence.mjs',
    templateId: 'repo/check-sprint-evidence',
    ownership: 'managed',
  },
  { path: 'docs/sprints/README.md', templateId: 'repo/sprint-readme', ownership: 'seeded' },
  {
    path: 'docs/sprints/example.contract.json',
    templateId: 'repo/sprint-example-contract',
    ownership: 'seeded',
  },
  {
    path: 'docs/sprints/example.evaluation.json',
    templateId: 'repo/sprint-example-evaluation',
    ownership: 'seeded',
  },
  {
    path: '.harness/fixtures/sprint-evidence/good/sprint.contract.json',
    templateId: 'repo/sprint-fixture-good-contract',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/good/sprint.evaluation.json',
    templateId: 'repo/sprint-fixture-good-evaluation',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/bad/sprint.contract.json',
    templateId: 'repo/sprint-fixture-bad-contract',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/bad/sprint.evaluation.json',
    templateId: 'repo/sprint-fixture-bad-evaluation',
    ownership: 'managed',
  },
] as const;

test('simultaneously retiring both removed legacy constraints ts/playwright-evaluation and repo/sprint-contract exits 0 and untracks everything while keeping bytes', (t) => {
  const seedBoth = (root: string) => {
    initializeProject(root, { installHooks: false });
    const baseFilePaths = readManifest(root)
      .files.map((f) => f.path)
      .sort();
    seedViaLegacyAdapter(t, root, [
      {
        id: 'ts/playwright-evaluation',
        files: LEGACY_PLAYWRIGHT_FILES.map((f) => ({ ...f })),
        packages: ['@playwright/test'],
      },
      {
        id: 'repo/sprint-contract',
        files: LEGACY_SPRINT_CONTRACT_FILES.map((f) => ({ ...f })),
      },
    ]);
    const allLegacyPaths = [
      ...LEGACY_PLAYWRIGHT_FILES.map((f) => f.path),
      ...LEGACY_SPRINT_CONTRACT_FILES.map((f) => f.path),
    ];
    const bytes = new Map(allLegacyPaths.map((path) => [path, readFileSync(join(root, path))]));
    assert.equal(readManifest(root).files.length, baseFilePaths.length + allLegacyPaths.length);
    return { baseFilePaths, allLegacyPaths, bytes };
  };

  // Path 1: programmatic applyRetire on both together.
  const rootA = makeTypeScriptProject(t);
  const seedA = seedBoth(rootA);
  const upgradeA = planUpgrade(rootA);
  for (const id of ['ts/playwright-evaluation', 'repo/sprint-contract']) {
    assert.equal(
      upgradeA.notices.some((n) => n.kind === 'constraint-removed' && n.constraintId === id),
      true,
    );
  }
  const appliedA = applyRetire(
    planRetire(rootA, { constraints: ['ts/playwright-evaluation', 'repo/sprint-contract'] }),
  );
  assert.equal(appliedA.audit.summary.errors, 0, JSON.stringify(appliedA.audit.findings));
  assert.equal(appliedA.audit.summary.warnings, 0);
  assert.equal(appliedA.removed.length, 0);
  assert.deepEqual(appliedA.manifest.constraints.map((c) => c.id).length, 7);
  assert.equal(appliedA.manifest.preset, 'minimal');

  // Path 2: real CLI retire --apply on both together in one command.
  const rootB = makeTypeScriptProject(t);
  const seedB = seedBoth(rootB);
  const cli = spawnSync(
    process.execPath,
    [
      join(PROJECT_ROOT, 'src', 'cli', 'main.ts'),
      'retire',
      '--root',
      rootB,
      '--constraints',
      'repo/sprint-contract,ts/playwright-evaluation',
      '--apply',
      '--json',
    ],
    { cwd: PROJECT_ROOT, encoding: 'utf8' },
  );
  assert.equal(cli.status, 0, `${cli.stdout}\n${cli.stderr}`);
  const cliOut = JSON.parse(cli.stdout) as {
    plan: { removedPackages: string[]; left: Array<{ path: string }> };
    applied: { audit: { summary: { errors: number; warnings: number } } } | null;
  };
  assert.deepEqual(cliOut.plan.removedPackages, []);
  assert.equal(cliOut.applied?.audit.summary.errors, 0);
  assert.equal(cliOut.applied?.audit.summary.warnings, 0);

  for (const [root, seed] of [
    [rootA, seedA],
    [rootB, seedB],
  ] as const) {
    const manifest = readManifest(root);
    assert.equal(manifest.preset, 'minimal');
    assert.equal(manifest.constraints.length, 7);
    assert.equal(
      manifest.constraints.some(
        (c) => c.id === 'ts/playwright-evaluation' || c.id === 'repo/sprint-contract',
      ),
      false,
    );
    assert.deepEqual(
      manifest.files.map((f) => f.path).sort(),
      seed.baseFilePaths,
      'tracked files return exactly to the original minimal set',
    );
    assert.equal(
      auditProject(root).findings.some(
        (f) => f.code === 'template-missing' || f.code === 'file-missing',
      ),
      false,
    );
    for (const [path, content] of seed.bytes) {
      assert.equal(existsSync(join(root, path)), true, `leftover kept on disk: ${path}`);
      assert.equal(Buffer.compare(readFileSync(join(root, path)), content) === 0, true, path);
    }
  }
});
