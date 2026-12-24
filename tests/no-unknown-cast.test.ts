import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { auditProject } from '../src/app/audit.ts';
import { readManifest } from '../src/core/manifest.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const SCRIPT_PATH = 'scripts/check-no-unknown-cast.mjs';
const GOOD_FIXTURE = '.harness/fixtures/no-unknown-cast/good.ts';
const BAD_FIXTURE = '.harness/fixtures/no-unknown-cast/bad.ts';
const CI_PATH = '.github/workflows/ci.yml';
const PRE_PUSH_PATH = '.githooks/pre-push';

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

test('ts/no-unknown-cast is an opt-in catalog constraint outside minimal and governance', () => {
  const facts = factsFor();
  const catalog = typescriptAdapter.catalogConstraints(facts);
  const def = catalog.find((constraint) => constraint.id === 'ts/no-unknown-cast');
  assert.ok(def);
  assert.equal(def.category, 'typecheck');
  assert.deepEqual(def.stages, ['pre-push', 'ci']);
  assert.equal(def.mode, 'enforce');
  assert.deepEqual(def.checkCommand, ['node', SCRIPT_PATH]);
  assert.deepEqual(def.packages, ['typescript@^6.0.3']);
  assert.deepEqual(def.files, [SCRIPT_PATH, GOOD_FIXTURE, BAD_FIXTURE]);
  assert.equal(def.ratchetExtractor, undefined);
  assert.equal(def.selftest.mode, 'fixture');
  assert.ok((def.selftest.negativeMustContain ?? '').trim().length > 0);

  for (const preset of typescriptAdapter.presets) {
    assert.equal(preset.constraints.includes('ts/no-unknown-cast'), false);
  }
  assert.deepEqual(
    typescriptAdapter.presets.find((preset) => preset.name === 'minimal')?.constraints,
    [
      'ts/lint',
      'ts/format',
      'ts/typecheck',
      'ts/test',
      'ts/coverage',
      'ts/no-empty-catch',
      'repo/agents-md',
    ],
  );
});

test('buildPlan filters files, packages, and stages for ts/no-unknown-cast selections', () => {
  const minimal = typescriptAdapter.buildPlan(factsFor());
  assert.equal(minimal.preset, 'minimal');
  assert.equal(
    minimal.constraints.some((c) => c.id === 'ts/no-unknown-cast'),
    false,
  );
  assert.equal(
    minimal.files.some((f) => f.path === SCRIPT_PATH),
    false,
  );

  const solo = typescriptAdapter.buildPlan(factsFor(), { constraints: ['ts/no-unknown-cast'] });
  assert.equal(solo.preset, 'custom');
  assert.deepEqual(solo.requiredPackages, ['typescript@^6.0.3']);
  assert.deepEqual(
    solo.files.map((f) => f.path).sort(),
    [BAD_FIXTURE, GOOD_FIXTURE, PRE_PUSH_PATH, SCRIPT_PATH, CI_PATH].sort(),
  );
  const scriptSpec = solo.files.find((f) => f.path === SCRIPT_PATH);
  assert.equal(scriptSpec?.ownership, 'managed');
  assert.equal(scriptSpec?.mode, 0o755);
  assert.equal(
    solo.files.some((f) => f.path === '.githooks/pre-commit'),
    false,
  );
  assert.equal(
    solo.files.some((f) => f.path === 'tsconfig.json'),
    false,
  );
  assert.equal(
    solo.files.some((f) => f.path === '.oxlintrc.json'),
    false,
  );

  const noCi = typescriptAdapter.buildPlan(factsFor(), {
    constraints: ['ts/no-unknown-cast'],
    noCi: true,
  });
  assert.deepEqual(noCi.constraints[0]?.stages, ['pre-push']);
  assert.equal(
    noCi.files.some((f) => f.path === CI_PATH),
    false,
  );
  assert.equal(
    noCi.files.some((f) => f.path === PRE_PUSH_PATH),
    true,
  );

  const report = typescriptAdapter.buildPlan(factsFor(), {
    constraints: ['ts/no-unknown-cast'],
    report: ['ts/no-unknown-cast'],
  });
  assert.equal(report.constraints[0]?.mode, 'report');

  assert.throws(
    () =>
      typescriptAdapter.buildPlan(factsFor(), {
        constraints: ['ts/no-unknown-cast'],
        ratchet: ['ts/no-unknown-cast'],
      }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
});

test('init with ts/no-unknown-cast wires pre-push and ci and audits cleanly', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/no-unknown-cast'], installHooks: false });

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'custom');
  assert.deepEqual(
    manifest.constraints.map((c) => c.id),
    ['ts/no-unknown-cast'],
  );
  assert.deepEqual(manifest.constraints[0]?.stages, ['pre-push', 'ci']);
  assert.equal(existsSync(join(root, SCRIPT_PATH)), true);
  assert.notEqual(statSync(join(root, SCRIPT_PATH)).mode & 0o111, 0);
  assert.equal(existsSync(join(root, GOOD_FIXTURE)), true);
  assert.equal(existsSync(join(root, BAD_FIXTURE)), true);

  const prePush = readFileSync(join(root, PRE_PUSH_PATH), 'utf8');
  assert.equal(prePush.includes(`\nnode ${SCRIPT_PATH}\n`), true);
  assert.equal(prePush.includes('oxlint'), false);
  const ci = readFileSync(join(root, CI_PATH), 'utf8');
  assert.equal(ci.includes(`- run: node ${SCRIPT_PATH}\n`), true);

  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('init --no-ci and add --no-ci keep ts/no-unknown-cast on pre-push only', (t) => {
  const initRoot = makeTypeScriptProject(t);
  initializeProject(initRoot, {
    constraints: ['ts/no-unknown-cast'],
    noCi: true,
    installHooks: false,
  });
  assert.equal(existsSync(join(initRoot, CI_PATH)), false);
  assert.equal(existsSync(join(initRoot, PRE_PUSH_PATH)), true);
  assert.deepEqual(readManifest(initRoot).constraints[0]?.stages, ['pre-push']);
  assert.deepEqual(auditProject(initRoot).summary, { errors: 0, warnings: 0, info: 0 });

  const addRoot = makeTypeScriptProject(t);
  initializeProject(addRoot, {
    constraints: ['ts/no-unknown-cast'],
    noCi: true,
    installHooks: false,
  });
  applyAdd(planAdd(addRoot, { constraints: ['ts/typecheck'], noCi: true }));
  assert.equal(existsSync(join(addRoot, CI_PATH)), false);
  assert.deepEqual(
    readManifest(addRoot).constraints.find((c) => c.id === 'ts/no-unknown-cast')?.stages,
    ['pre-push'],
  );
  assert.deepEqual(auditProject(addRoot).summary, { errors: 0, warnings: 0, info: 0 });
});

test('ts/no-unknown-cast supports report and enforce mode switches and upgrade suggestions', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/no-unknown-cast'], installHooks: false });

  applyUpgrade(planUpgrade(root, { report: ['ts/no-unknown-cast'] }));
  let manifest = readManifest(root);
  assert.equal(manifest.constraints[0]?.mode, 'report');
  assert.equal(manifest.preset, 'custom');
  assert.equal(
    readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes(`node ${SCRIPT_PATH} || true`),
    true,
  );
  assert.equal(readFileSync(join(root, CI_PATH), 'utf8').includes('continue-on-error: true'), true);
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(auditProject(root).summary.warnings, 1);

  applyUpgrade(planUpgrade(root, { enforce: ['ts/no-unknown-cast'] }));
  manifest = readManifest(root);
  assert.equal(manifest.constraints[0]?.mode, 'enforce');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const minimalRoot = makeTypeScriptProject(t);
  initializeProject(minimalRoot, { installHooks: false });
  const dryUpgrade = planUpgrade(minimalRoot);
  assert.equal(
    dryUpgrade.suggestions.some((s) => s.constraintId === 'ts/no-unknown-cast'),
    true,
  );
  applyUpgrade(dryUpgrade);
  manifest = readManifest(minimalRoot);
  assert.equal(manifest.preset, 'minimal');
  assert.equal(
    manifest.constraints.some((c) => c.id === 'ts/no-unknown-cast'),
    false,
  );
  assert.equal(existsSync(join(minimalRoot, SCRIPT_PATH)), false);
});

test('add and retire ts/no-unknown-cast manage exclusive files and stage wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'], installHooks: false });

  applyAdd(planAdd(root, { constraints: ['ts/no-unknown-cast'] }));
  assert.equal(existsSync(join(root, SCRIPT_PATH)), true);
  assert.equal(readManifest(root).constraints.length, 2);
  assert.equal(readManifest(root).preset, 'custom');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyRetire(planRetire(root, { constraints: ['ts/no-unknown-cast'] }));
  assert.equal(existsSync(join(root, SCRIPT_PATH)), false);
  assert.equal(existsSync(join(root, GOOD_FIXTURE)), false);
  assert.equal(existsSync(join(root, BAD_FIXTURE)), false);
  assert.equal(
    readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes('check-no-unknown-cast'),
    false,
  );
  const ciAfter = readFileSync(join(root, CI_PATH), 'utf8');
  assert.equal(ciAfter.includes('check-no-unknown-cast'), false);
  assert.equal(ciAfter.includes('tsc --noEmit'), true);
  assert.equal(readManifest(root).preset, 'custom');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});
