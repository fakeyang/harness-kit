import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { inspectProject } from '../src/app/inspect.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { HarnessError } from '../src/core/errors.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import type { SelftestSpec } from '../src/core/types.ts';

const REQUIRED_PACKAGES = [
  'oxlint',
  'prettier',
  'typescript',
  '@types/node',
  'vitest',
  '@vitest/coverage-v8',
];

function makeTypeScriptProject(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-kit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify({
      name: 'temp-project',
      private: true,
      type: 'module',
      packageManager: 'pnpm@12.6.0',
      devDependencies: Object.fromEntries(REQUIRED_PACKAGES.map(name => [name, '^0.0.0'])),
    }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, 'src', 'index.ts'),
    'export function add(left: number, right: number): number {\n  return left + right;\n}\n',
  );
  return root;
}

test('inspect detects the TypeScript adapter and package manager', t => {
  const root = makeTypeScriptProject(t);
  const result = inspectProject(root);

  assert.equal(result.project.stack, 'typescript-node');
  assert.equal(result.project.packageManager, 'pnpm');
  assert.equal(result.adapter?.id, 'typescript-node');
});

test('plan is read-only and produces the first vertical slice', t => {
  const root = makeTypeScriptProject(t);
  const { projectPlan } = buildProjectPlan(root);

  assert.equal(projectPlan.constraints.length, 6);
  assert.equal(projectPlan.files.length, 30);
  assert.equal(projectPlan.conflicts.length, 0);
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), false);
  assert.equal(projectPlan.requiredPackages.some(spec => spec.startsWith('typescript@')), true);
  assert.equal(
    projectPlan.constraints.every(constraint => constraint.selftest.mode === 'fixture'),
    true,
  );
  assert.equal(
    projectPlan.constraints.every(constraint => constraint.selftest.negativeMustContain !== undefined),
    true,
  );
});

test('init writes generated files and a manifest', t => {
  const root = makeTypeScriptProject(t);
  const result = initializeProject(root);

  assert.equal(result.files.length, 30);
  assert.equal(result.constraints.length, 6);
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), true);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), true);
  assert.equal(existsSync(join(root, '.github', 'workflows', 'ci.yml')), true);

  const manifest = readManifest(root);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.constraints.length, 6);
  assert.equal(manifest.files.length, 30);
  assert.equal(manifest.files.every(file => file.sha256.length === 64), true);
  assert.equal(manifest.constraints.every(constraint => constraint.selftest.mode === 'fixture'), true);
});

test('init activates generated hooks in a Git repository', t => {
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

test('init refuses to overwrite an existing managed file', t => {
  const root = makeTypeScriptProject(t);
  writeFileSync(join(root, '.oxlintrc.json'), '{"existing": true}\n');

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => error instanceof HarnessError && error.code === 'init-conflict',
  );
  assert.equal(existsSync(join(root, '.harness', 'manifest.json')), false);
});

test('audit passes after init and detects broken wiring', t => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const before = auditProject(root);
  assert.equal(before.summary.errors, 0);
  assert.equal(before.summary.warnings, 0);

  const hookPath = join(root, '.githooks', 'pre-commit');
  const hook = readFileSync(hookPath, 'utf8');
  writeFileSync(hookPath, hook.replace('oxlint .', 'echo lint-skipped'));

  const after = auditProject(root);
  assert.equal(after.summary.errors > 0, true);
  assert.equal(after.findings.some(finding => finding.code === 'wiring-not-found'), true);
});

test('selftest runner proves both positive and negative fixtures', t => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(
    join(root, 'check.mjs'),
    [
      'const value = process.argv[2];',
      "if (value === 'bad') {",
      "  console.error('bad fixture');",
      '  process.exit(1);',
      '}',
      'process.exit(0);',
      '',
    ].join('\n'),
  );

  const selftest: SelftestSpec = {
    mode: 'fixture',
    command: ['node', 'check.mjs'],
    positiveArgs: ['good'],
    negativeArgs: ['bad'],
    negativeMustContain: 'bad fixture',
  };
  const manifest = validateManifest({
    schemaVersion: 1,
    generator: { name: 'harness-kit', version: '0.1.0' },
    project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'pnpm' },
    preset: 'minimal',
    constraints: [{
      id: 'test/fixture',
      title: 'Fixture check',
      category: 'style',
      stages: ['pre-commit'],
      mode: 'enforce',
      checkCommand: ['node', 'check.mjs'],
      remediation: 'Fix the fixture.',
      selftest,
    }],
    files: [],
  });
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const results = runSelftests(root);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.passed, true);
});

test('selftest rejects a fixture without a negative expectation string', t => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(
    join(root, 'check.mjs'),
    "const value = process.argv[2];\nif (value === 'bad') process.exit(1);\n",
  );

  const manifest = validateManifest({
    schemaVersion: 1,
    generator: { name: 'harness-kit', version: '0.1.0' },
    project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'pnpm' },
    preset: 'minimal',
    constraints: [{
      id: 'test/weak-fixture',
      title: 'Weak fixture check',
      category: 'style',
      stages: ['pre-commit'],
      mode: 'enforce',
      checkCommand: ['node', 'check.mjs'],
      remediation: 'Fix the fixture.',
      selftest: {
        mode: 'fixture',
        command: ['node', 'check.mjs'],
        positiveArgs: ['good'],
        negativeArgs: ['bad'],
      },
    }],
    files: [],
  });
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const results = runSelftests(root);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.passed, false);
  assert.equal(results[0]?.checks[0]?.label, 'fixture expectation');
});

test('upgrade updates safe files and creates a sidecar for modified files', t => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);

  const oxlint = manifest.files.find(file => file.path === '.oxlintrc.json');
  const prettier = manifest.files.find(file => file.path === '.prettierrc.json');
  assert.ok(oxlint);
  assert.ok(prettier);

  const oldOxlint = 'old oxlint content\n';
  writeFileSync(join(root, '.oxlintrc.json'), oldOxlint);
  oxlint.templateVersion = 0;
  oxlint.sha256 = sha256(oldOxlint);

  writeFileSync(join(root, '.prettierrc.json'), 'locally modified content\n');
  prettier.templateVersion = 0;

  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  const oxlintChange = plan.changes.find(change => change.path === '.oxlintrc.json');
  const prettierChange = plan.changes.find(change => change.path === '.prettierrc.json');
  assert.equal(oxlintChange?.action, 'update');
  assert.equal(prettierChange?.action, 'merge');

  applyUpgrade(plan);

  const expected = typescriptAdapter.template('ts/oxlint')?.render({
    projectName: 'temp-project',
    packageManager: 'pnpm',
  });
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), expected);
  assert.equal(readFileSync(join(root, '.prettierrc.json'), 'utf8'), 'locally modified content\n');
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), true);

  const upgraded = readManifest(root);
  const upgradedOxlint = upgraded.files.find(file => file.path === '.oxlintrc.json');
  const upgradedPrettier = upgraded.files.find(file => file.path === '.prettierrc.json');
  assert.equal(upgradedOxlint?.templateVersion, 1);
  assert.equal(upgradedPrettier?.templateVersion, 0);
});
