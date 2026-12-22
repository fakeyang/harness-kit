import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { inspectProject } from '../src/app/inspect.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { applyChangeSet } from '../src/core/change-set.ts';
import { HarnessError } from '../src/core/errors.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import type { PlannedChange, SelftestSpec } from '../src/core/types.ts';

const REQUIRED_PACKAGES = [
  'oxlint',
  'prettier',
  'typescript',
  '@types/node',
  'vitest',
  '@vitest/coverage-v8',
];

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof HarnessError && error.code === code;
}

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

test('apply rejects create, update, and delete through a symlinked parent', t => {
  const root = makeTypeScriptProject(t);
  const outside = mkdtempSync(join(tmpdir(), 'harness-kit-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const original = 'outside content\n';
  writeFileSync(join(outside, 'victim.txt'), original);

  try {
    symlinkSync(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      t.skip('directory symlinks are not available');
      return;
    }
    throw error;
  }

  const changes: PlannedChange[] = [
    {
      path: 'linked/created.txt',
      action: 'create',
      ownership: 'managed',
      content: 'must not escape\n',
      reason: 'test symlinked create',
    },
    {
      path: 'linked/victim.txt',
      action: 'update',
      ownership: 'managed',
      expectedHash: sha256(original),
      content: 'must not escape\n',
      reason: 'test symlinked update',
    },
    {
      path: 'linked/victim.txt',
      action: 'delete',
      ownership: 'managed',
      expectedHash: sha256(original),
      reason: 'test symlinked delete',
    },
  ];

  for (const change of changes) {
    assert.throws(
      () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes: [change] }),
      (error: unknown) => hasErrorCode(error, 'path-outside-root'),
    );
  }

  assert.equal(readFileSync(join(outside, 'victim.txt'), 'utf8'), original);
  assert.equal(existsSync(join(outside, 'created.txt')), false);
});

test('apply preflight rejects an invalid later path without applying earlier changes', t => {
  const root = makeTypeScriptProject(t);
  const original = 'original\n';
  writeFileSync(join(root, 'first.txt'), original);
  writeFileSync(join(root, 'blocker'), 'not a directory\n');

  const changes: PlannedChange[] = [
    {
      path: 'first.txt',
      action: 'update',
      ownership: 'managed',
      expectedHash: sha256(original),
      content: 'updated\n',
      reason: 'safe earlier update',
    },
    {
      path: 'blocker/child.txt',
      action: 'create',
      ownership: 'managed',
      content: 'invalid\n',
      reason: 'invalid later create',
    },
  ];

  assert.throws(
    () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes }),
    (error: unknown) => hasErrorCode(error, 'path-invalid'),
  );
  assert.equal(readFileSync(join(root, 'first.txt'), 'utf8'), original);
});

test('apply rejects nested planned output paths before writing either file', t => {
  const root = makeTypeScriptProject(t);
  const changes: PlannedChange[] = [
    {
      path: 'nested',
      action: 'create',
      ownership: 'managed',
      content: 'file, not a directory\n',
      reason: 'planned parent file',
    },
    {
      path: 'nested/child.txt',
      action: 'create',
      ownership: 'managed',
      content: 'cannot be created below a file\n',
      reason: 'planned child file',
    },
  ];

  assert.throws(
    () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes }),
    (error: unknown) => hasErrorCode(error, 'change-invalid'),
  );
  assert.equal(existsSync(join(root, 'nested')), false);
});

test('init preflights a dangling manifest symlink before generating files', t => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });

  try {
    symlinkSync('missing-manifest-target', join(root, '.harness', 'manifest.json'), 'file');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      t.skip('file symlinks are not available');
      return;
    }
    throw error;
  }

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => hasErrorCode(error, 'path-invalid'),
  );
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);
});

test('upgrade refuses to apply when the manifest changed after planning', t => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);
  const oxlint = manifest.files.find(file => file.path === '.oxlintrc.json');
  assert.ok(oxlint);

  const oldOxlint = 'old oxlint content\n';
  writeFileSync(join(root, '.oxlintrc.json'), oldOxlint);
  oxlint.templateVersion = 0;
  oxlint.sha256 = sha256(oldOxlint);
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  const changedManifest = readManifest(root);
  changedManifest.preset = 'owner-changed-after-plan';
  writeFileSync(
    join(root, '.harness', 'manifest.json'),
    `${JSON.stringify(changedManifest, null, 2)}\n`,
  );

  assert.throws(
    () => applyUpgrade(plan),
    (error: unknown) => hasErrorCode(error, 'manifest-modified'),
  );
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), oldOxlint);
  assert.equal(readManifest(root).preset, 'owner-changed-after-plan');
});

test('upgrade refuses a merge when its target changed after planning', t => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);
  const prettier = manifest.files.find(file => file.path === '.prettierrc.json');
  assert.ok(prettier);

  writeFileSync(join(root, '.prettierrc.json'), 'locally modified content\n');
  prettier.templateVersion = 0;
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  assert.equal(plan.changes.find(change => change.path === '.prettierrc.json')?.action, 'merge');

  writeFileSync(join(root, '.prettierrc.json'), 'changed again after planning\n');
  assert.throws(
    () => applyUpgrade(plan),
    (error: unknown) => hasErrorCode(error, 'file-modified'),
  );
  assert.equal(readFileSync(join(root, '.prettierrc.json'), 'utf8'), 'changed again after planning\n');
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), false);
});

test('init preserves an existing Git hooksPath and reports a conflict', t => {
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
    execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' }).trim(),
    '.husky',
  );
  assert.equal(readManifest(root).hooks?.installed, false);
});

test('manifest rejects empty commands and blank negative expectations', t => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const emptyCheckCommand = readManifest(root);
  const checkConstraint = emptyCheckCommand.constraints[0];
  assert.ok(checkConstraint);
  checkConstraint.checkCommand = [];
  assert.throws(
    () => validateManifest(emptyCheckCommand),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const emptySelftestCommand = readManifest(root);
  const selftestConstraint = emptySelftestCommand.constraints[0];
  assert.ok(selftestConstraint);
  selftestConstraint.selftest.command = [];
  assert.throws(
    () => validateManifest(emptySelftestCommand),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const blankExpectation = readManifest(root);
  const expectationConstraint = blankExpectation.constraints[0];
  assert.ok(expectationConstraint);
  expectationConstraint.selftest.negativeMustContain = '   ';
  assert.throws(
    () => validateManifest(blankExpectation),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('audit rejects commented, echoed, and neutralized command wiring', t => {
  const variants = [
    {
      name: 'commented shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) => content.replace('pnpm exec oxlint .', '# pnpm exec oxlint .'),
    },
    {
      name: 'echoed shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) => content.replace('pnpm exec oxlint .', 'echo "pnpm exec oxlint ."'),
    },
    {
      name: 'continued echo shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) => content.replace(
        'pnpm exec oxlint .',
        ['echo \\', 'pnpm exec oxlint .'].join('\n'),
      ),
    },
    {
      name: 'neutralized shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) => content.replace('pnpm exec oxlint .', 'pnpm exec oxlint . || true'),
    },
    {
      name: 'commented CI command',
      path: '.github/workflows/ci.yml',
      replace: (content: string) => content.replace(
        '  - run: pnpm exec oxlint .',
        '  # - run: pnpm exec oxlint .',
      ),
    },
    {
      name: 'CI block scalar text',
      path: '.github/workflows/ci.yml',
      replace: (content: string) => content.replace(
        '  - run: pnpm exec oxlint .',
        '  - run: |\n        - run: pnpm exec oxlint .',
      ),
    },
    {
      name: 'CI block scalar text with explicit indentation',
      path: '.github/workflows/ci.yml',
      replace: (content: string) => content.replace(
        '  - run: pnpm exec oxlint .',
        '  - run: |2\n        - run: pnpm exec oxlint .',
      ),
    },
  ];

  for (const variant of variants) {
    const root = makeTypeScriptProject(t);
    initializeProject(root);
    writeFileSync(join(root, variant.path), variant.replace(readFileSync(join(root, variant.path), 'utf8')));

    const report = auditProject(root);
    assert.equal(
      report.findings.some(
        finding => finding.code === 'wiring-not-found' && finding.path === variant.path,
      ),
      true,
      variant.name,
    );
  }
});
