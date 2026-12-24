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
import test from 'node:test';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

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
