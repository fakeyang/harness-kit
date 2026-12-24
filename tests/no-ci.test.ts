import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { parseArgs, selectionFromOptions } from '../src/cli/args.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { auditProject } from '../src/app/audit.ts';
import { readManifest } from '../src/core/manifest.ts';
import { runCommand } from '../src/core/commands.ts';
import { configuredHooksPath } from '../src/app/hooks.ts';
import { PROJECT_ROOT, makeTypeScriptProject } from './helpers.ts';

const CI_PATH = '.github/workflows/ci.yml';

function runCli(root: string, args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(PROJECT_ROOT, 'src', 'cli', 'main.ts'), ...args, '--root', root, '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

test('parseArgs accepts --no-ci only on plan, init, and add', () => {
  for (const argv of [
    ['plan', '--no-ci'],
    ['init', '--no-ci'],
    ['add', '--constraints', 'ts/coverage', '--no-ci'],
  ]) {
    const options = parseArgs(argv);
    assert.deepEqual(options.errors, []);
    assert.equal(options.noCi, true);
    assert.equal(selectionFromOptions(options).noCi, true);
  }

  for (const argv of [
    ['retire', '--constraints', 'ts/lint', '--no-ci'],
    ['upgrade', '--no-ci'],
    ['audit', '--no-ci'],
    ['selftest', '--no-ci'],
  ]) {
    const options = parseArgs(argv);
    assert.ok(
      options.errors.some((error) => error.includes('--no-ci')),
      `expected --no-ci command-scope error for ${argv.join(' ')}, got ${JSON.stringify(options.errors)}`,
    );
  }
});

test('plan --no-ci reports effective stages without ci.yml and leaves catalog stages untouched', (t) => {
  const root = makeTypeScriptProject(t);
  const { projectPlan } = buildProjectPlan(root, { noCi: true });
  assert.equal(existsSync(join(root, CI_PATH)), false);

  const paths = projectPlan.files.map((file) => file.path);
  assert.equal(paths.includes(CI_PATH), false);
  assert.equal(paths.includes('.githooks/pre-commit'), true);
  assert.equal(paths.includes('.githooks/pre-push'), true);

  const stagesById = new Map(projectPlan.constraints.map((c) => [c.id, c.stages]));
  assert.deepEqual(stagesById.get('ts/lint'), ['pre-commit']);
  assert.deepEqual(stagesById.get('ts/typecheck'), ['pre-push']);
  assert.deepEqual(stagesById.get('ts/coverage'), []);

  const catalogLint = typescriptAdapter
    .catalogConstraints(projectPlan.project)
    .find((c) => c.id === 'ts/lint');
  assert.deepEqual(catalogLint?.stages, ['pre-commit', 'ci']);
});

test('init --no-ci on minimal omits ci.yml, keeps configs/selftest stages, and audits cleanly', (t) => {
  const root = makeTypeScriptProject(t);
  const result = runCli(root, ['init', '--no-ci']);
  assert.equal(result.status, 0, result.stderr);

  assert.equal(existsSync(join(root, CI_PATH)), false);
  assert.equal(existsSync(join(root, '.githooks/pre-commit')), true);
  assert.equal(existsSync(join(root, '.githooks/pre-push')), true);
  assert.equal(existsSync(join(root, 'vitest.config.ts')), true);

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'minimal');
  assert.equal(
    manifest.files.some((file) => file.path === CI_PATH),
    false,
  );
  for (const constraint of manifest.constraints) {
    assert.equal(constraint.stages.includes('ci'), false);
  }

  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const upgradeReport = applyUpgrade(planUpgrade(root, { report: ['ts/lint'] }));
  assert.ok(upgradeReport.applied.length >= 1);
  assert.equal(existsSync(join(root, CI_PATH)), false);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.stages.length, 1);
  const reportAudit = auditProject(root);
  assert.equal(reportAudit.summary.errors, 0);
  assert.equal(reportAudit.summary.warnings, 1);
  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyRetire(planRetire(root, { constraints: ['ts/typecheck'] }));
  assert.equal(existsSync(join(root, CI_PATH)), false);
  assert.equal(auditProject(root).summary.errors, 0);
});

test('init --no-ci with only a ci-only constraint keeps config and checkCommand without stage files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/coverage'], noCi: true, installHooks: false });

  assert.equal(existsSync(join(root, CI_PATH)), false);
  assert.equal(existsSync(join(root, '.githooks/pre-commit')), false);
  assert.equal(existsSync(join(root, '.githooks/pre-push')), false);
  assert.equal(existsSync(join(root, 'vitest.config.ts')), true);

  const manifest = readManifest(root);
  assert.equal('hooks' in manifest, false);
  assert.equal(manifest.constraints.length, 1);
  assert.deepEqual(manifest.constraints[0]?.stages, []);
  assert.ok((manifest.constraints[0]?.checkCommand.length ?? 0) > 0);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('add --no-ci adds constraints without ci stage; existing ci.yml untouched; later add can add ci back', (t) => {
  const existingCiRoot = makeTypeScriptProject(t);
  initializeProject(existingCiRoot, { constraints: ['ts/lint'], installHooks: false });
  const ciFile = join(existingCiRoot, CI_PATH);
  assert.equal(existsSync(ciFile), true);
  const beforeCi = readFileSync(ciFile, 'utf8');

  applyAdd(planAdd(existingCiRoot, { constraints: ['ts/coverage'], noCi: true }));
  assert.equal(readFileSync(ciFile, 'utf8'), beforeCi);
  const manifestWithCi = readManifest(existingCiRoot);
  assert.deepEqual(manifestWithCi.constraints.find((c) => c.id === 'ts/coverage')?.stages, []);
  assert.deepEqual(manifestWithCi.constraints.find((c) => c.id === 'ts/lint')?.stages, [
    'pre-commit',
    'ci',
  ]);
  assert.deepEqual(auditProject(existingCiRoot).summary, { errors: 0, warnings: 0, info: 0 });

  const noCiRoot = makeTypeScriptProject(t);
  initializeProject(noCiRoot, { constraints: ['ts/lint'], noCi: true, installHooks: false });
  assert.equal(existsSync(join(noCiRoot, CI_PATH)), false);

  const dryAdd = planAdd(noCiRoot, { constraints: ['ts/coverage'], noCi: true });
  assert.equal(
    dryAdd.changes.some((change) => change.path === CI_PATH),
    false,
  );
  applyAdd(dryAdd);
  assert.equal(existsSync(join(noCiRoot, CI_PATH)), false);
  assert.deepEqual(auditProject(noCiRoot).summary, { errors: 0, warnings: 0, info: 0 });

  applyAdd(planAdd(noCiRoot, { constraints: ['ts/typecheck'] }));
  const ciPath = join(noCiRoot, CI_PATH);
  assert.equal(existsSync(ciPath), true);
  const newCi = readFileSync(ciPath, 'utf8');
  assert.equal(newCi.includes('tsc --noEmit'), true);
  assert.equal(newCi.includes('vitest run --coverage'), false);
  assert.equal(newCi.includes('oxlint .'), false);
  assert.deepEqual(auditProject(noCiRoot).summary, { errors: 0, warnings: 0, info: 0 });
});

test('add --no-ci from ci-only init installs pre-commit hooks and wires manifest.hooks cleanly', (t) => {
  const root = makeTypeScriptProject(t);
  const gitInit = runCommand(root, ['git', 'init', '-q']);
  assert.equal(gitInit.exitCode, 0, gitInit.stderr);

  initializeProject(root, { constraints: ['ts/coverage'], noCi: true, installHooks: false });
  assert.equal(readManifest(root).hooks, undefined);
  assert.equal(configuredHooksPath(root), null);
  assert.equal(existsSync(join(root, '.githooks/pre-commit')), false);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyAdd(planAdd(root, { constraints: ['ts/lint'], noCi: true }));

  assert.equal(existsSync(join(root, CI_PATH)), false);
  const preCommitPath = join(root, '.githooks/pre-commit');
  assert.equal(existsSync(preCommitPath), true);
  assert.equal(readFileSync(preCommitPath, 'utf8').includes('oxlint'), true);

  const manifest = readManifest(root);
  assert.deepEqual(manifest.constraints.find((c) => c.id === 'ts/coverage')?.stages, []);
  assert.deepEqual(manifest.constraints.find((c) => c.id === 'ts/lint')?.stages, ['pre-commit']);
  assert.notEqual(manifest.hooks, undefined);
  assert.equal(manifest.hooks?.path, '.githooks');
  assert.equal(manifest.hooks?.installed, true);
  assert.equal(configuredHooksPath(root), '.githooks');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});
