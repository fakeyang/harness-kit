import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { readManifest } from '../src/core/manifest.ts';
import { RATCHET_WRAPPER_PATH } from '../src/core/ratchet.ts';
import { makeTypeScriptProject, PROJECT_ROOT } from './helpers.ts';

const ID = 'ts/no-explicit-any';
const CONFIG_PATH = '.oxlintrc-no-explicit-any.json';
const GOOD_FIXTURE = '.harness/fixtures/no-explicit-any/good.ts';
const BAD_FIXTURE = '.harness/fixtures/no-explicit-any/bad.ts';
const PRE_COMMIT_PATH = '.githooks/pre-commit';
const CI_PATH = '.github/workflows/ci.yml';

function factsFor(packageManager: 'pnpm' | 'npm' = 'pnpm') {
  return {
    root: '/virtual/project',
    name: 'virtual-project',
    stack: 'typescript-node' as const,
    packageManager,
    hasPackageJson: true,
    hasTsconfig: false,
    hasGit: false,
    existingFiles: [],
    ciFiles: [],
  };
}

function linkOxlint(t: TestContext, root: string): void {
  const packagePath = join(root, 'package.json');
  const packageJson = JSON.parse(readFileSync(packagePath, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    packagePath,
    `${JSON.stringify({ ...packageJson, packageManager: 'npm@10.0.0' }, null, 2)}\n`,
  );
  mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
  try {
    symlinkSync(
      join(PROJECT_ROOT, 'node_modules', '.bin', 'oxlint'),
      join(root, 'node_modules', '.bin', 'oxlint'),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      t.skip('oxlint symlink is not available');
      return;
    }
    throw error;
  }
}

function runCheck(root: string) {
  const constraint = readManifest(root).constraints.find((item) => item.id === ID);
  assert.ok(constraint);
  const result = spawnSync(constraint.checkCommand[0] ?? '', constraint.checkCommand.slice(1), {
    cwd: root,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
    error: result.error,
  };
}

test('ts/no-explicit-any is opt-in and filters its independent config and stages', () => {
  const facts = factsFor();
  const def = typescriptAdapter
    .catalogConstraints(facts)
    .find((constraint) => constraint.id === ID);
  assert.ok(def);
  assert.equal(def.category, 'lint');
  assert.deepEqual(def.stages, ['pre-commit', 'ci']);
  assert.equal(def.ratchetExtractor, 'oxlint');
  assert.deepEqual(def.files, [CONFIG_PATH, GOOD_FIXTURE, BAD_FIXTURE]);
  assert.deepEqual(def.packages, ['oxlint']);
  assert.equal(def.selftest.negativeMustContain, 'typescript(no-explicit-any)');
  assert.equal(def.files.includes('.oxlintrc.json'), false);

  for (const preset of typescriptAdapter.presets) {
    assert.equal(preset.constraints.includes(ID), false);
  }
  const minimal = typescriptAdapter.buildPlan(facts);
  assert.equal(
    minimal.constraints.some((constraint) => constraint.id === ID),
    false,
  );
  assert.equal(
    minimal.files.some((file) => file.path === CONFIG_PATH),
    false,
  );

  const solo = typescriptAdapter.buildPlan(facts, { constraints: [ID] });
  assert.equal(solo.preset, 'custom');
  assert.deepEqual(solo.requiredPackages, ['oxlint']);
  assert.deepEqual(
    solo.files.map((file) => file.path).sort(),
    [CONFIG_PATH, GOOD_FIXTURE, BAD_FIXTURE, PRE_COMMIT_PATH, CI_PATH].sort(),
  );
  assert.equal(
    solo.files.some((file) => file.path === '.oxlintrc.json'),
    false,
  );
  assert.equal(
    solo.files.every((file) => file.ownership === 'managed'),
    true,
  );

  const noCi = typescriptAdapter.buildPlan(facts, { constraints: [ID], noCi: true });
  assert.deepEqual(noCi.constraints[0]?.stages, ['pre-commit']);
  assert.equal(
    noCi.files.some((file) => file.path === CI_PATH),
    false,
  );
  assert.equal(
    typescriptAdapter.buildPlan(facts, { constraints: [ID], report: [ID] }).constraints[0]?.mode,
    'report',
  );
  const ratchet = typescriptAdapter.buildPlan(facts, { constraints: [ID], ratchet: [ID] });
  assert.equal(ratchet.constraints[0]?.mode, 'ratchet');
  assert.equal(
    ratchet.files.some((file) => file.path === RATCHET_WRAPPER_PATH),
    true,
  );
});

test('real Oxlint selftest passes and the project command catches explicit any', (t) => {
  const root = makeTypeScriptProject(t);
  linkOxlint(t, root);
  initializeProject(root, { constraints: [ID], installHooks: false });

  const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8')) as {
    categories: Record<string, string>;
    rules: Record<string, string>;
  };
  assert.equal(config.categories.correctness, 'off');
  assert.equal(config.rules['typescript/no-explicit-any'], 'error');
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  const selftests = runSelftests(root);
  assert.equal(selftests.length, 1);
  assert.equal(selftests[0]?.passed, true, JSON.stringify(selftests, null, 2));

  const clean = runCheck(root);
  assert.equal(clean.error, undefined);
  assert.equal(clean.status, 0, clean.output);
  const badPath = join(root, 'src', 'bad-any.ts');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(badPath, 'export const value: any = 1;\n');
  const bad = runCheck(root);
  assert.notEqual(bad.status, 0);
  assert.equal(bad.output.includes('typescript(no-explicit-any)'), true, bad.output);
  rmSync(badPath);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('no-explicit-any supports report, ratchet, and enforce wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });

  applyUpgrade(planUpgrade(root, { report: [ID] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'report');
  assert.equal(readFileSync(join(root, PRE_COMMIT_PATH), 'utf8').includes('|| true'), true);
  assert.equal(auditProject(root).summary.warnings, 1);

  const applied = applyUpgrade(planUpgrade(root, { ratchet: [ID] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'ratchet');
  assert.equal(applied.audit.summary.errors > 0, true);
  assert.equal(
    readFileSync(join(root, PRE_COMMIT_PATH), 'utf8').includes('--extractor oxlint'),
    true,
  );

  applyUpgrade(planUpgrade(root, { enforce: [ID] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');
  assert.equal(readManifest(root).baseline, undefined);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('add and retire no-explicit-any leave the shared lint config untouched', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });
  const lintBefore = readFileSync(join(root, '.oxlintrc.json'), 'utf8');

  applyAdd(planAdd(root, { constraints: [ID] }));
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), lintBefore);
  assert.equal(existsSync(join(root, CONFIG_PATH)), true);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyRetire(planRetire(root, { constraints: [ID] }));
  assert.equal(existsSync(join(root, CONFIG_PATH)), false);
  assert.equal(existsSync(join(root, GOOD_FIXTURE)), false);
  assert.equal(existsSync(join(root, BAD_FIXTURE)), false);
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), lintBefore);
  assert.equal(
    readFileSync(join(root, PRE_COMMIT_PATH), 'utf8').includes('no-explicit-any'),
    false,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});
