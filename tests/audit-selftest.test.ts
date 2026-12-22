import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { executableCommand } from '../src/adapters/typescript/templates.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import type { SelftestSpec } from '../src/core/types.ts';
import test from 'node:test';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

test('audit passes after init and detects broken wiring', (t) => {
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
  assert.equal(
    after.findings.some((finding) => finding.code === 'wiring-not-found'),
    true,
  );
});

test('selftest runner proves both positive and negative fixtures', (t) => {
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
    constraints: [
      {
        id: 'test/fixture',
        title: 'Fixture check',
        category: 'style',
        stages: ['pre-commit'],
        mode: 'enforce',
        checkCommand: ['node', 'check.mjs'],
        remediation: 'Fix the fixture.',
        selftest,
      },
    ],
    files: [],
  });
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const results = runSelftests(root);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.passed, true);
});

test('selftest rejects a fixture without a negative expectation string', (t) => {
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
    constraints: [
      {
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
      },
    ],
    files: [],
  });
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const results = runSelftests(root);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.passed, false);
  assert.equal(results[0]?.checks[0]?.label, 'fixture expectation');
});

test('audit rejects commented, echoed, and neutralized command wiring', (t) => {
  const variants = [
    {
      name: 'commented shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) => content.replace('pnpm exec oxlint .', '# pnpm exec oxlint .'),
    },
    {
      name: 'echoed shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) =>
        content.replace('pnpm exec oxlint .', 'echo "pnpm exec oxlint ."'),
    },
    {
      name: 'continued echo shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) =>
        content.replace('pnpm exec oxlint .', ['echo \\', 'pnpm exec oxlint .'].join('\n')),
    },
    {
      name: 'neutralized shell command',
      path: '.githooks/pre-commit',
      replace: (content: string) =>
        content.replace('pnpm exec oxlint .', 'pnpm exec oxlint . || true'),
    },
    {
      name: 'commented CI command',
      path: '.github/workflows/ci.yml',
      replace: (content: string) =>
        content.replace('  - run: pnpm exec oxlint .', '  # - run: pnpm exec oxlint .'),
    },
    {
      name: 'CI block scalar text',
      path: '.github/workflows/ci.yml',
      replace: (content: string) =>
        content.replace(
          '  - run: pnpm exec oxlint .',
          '  - run: |\n        - run: pnpm exec oxlint .',
        ),
    },
    {
      name: 'CI block scalar text with explicit indentation',
      path: '.github/workflows/ci.yml',
      replace: (content: string) =>
        content.replace(
          '  - run: pnpm exec oxlint .',
          '  - run: |2\n        - run: pnpm exec oxlint .',
        ),
    },
  ];

  for (const variant of variants) {
    const root = makeTypeScriptProject(t);
    initializeProject(root);
    writeFileSync(
      join(root, variant.path),
      variant.replace(readFileSync(join(root, variant.path), 'utf8')),
    );

    const report = auditProject(root);
    assert.equal(
      report.findings.some(
        (finding) => finding.code === 'wiring-not-found' && finding.path === variant.path,
      ),
      true,
      variant.name,
    );
  }
});

test('selftest matches negativeMustContain in full output beyond the display excerpt', (t) => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(
    join(root, 'check-long.mjs'),
    [
      "if (process.argv[2] === 'bad') {",
      "  process.stdout.write('x'.repeat(5000) + '\\n');",
      "  console.error('expected-finding-at-tail');",
      '  process.exit(1);',
      '}',
      'process.exit(0);',
      '',
    ].join('\n'),
  );

  const manifest = validateManifest({
    schemaVersion: 1,
    generator: { name: 'harness-kit', version: '0.1.0' },
    project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'pnpm' },
    preset: 'minimal',
    constraints: [
      {
        id: 'test/long-output',
        title: 'Long output fixture check',
        category: 'style',
        stages: ['pre-commit'],
        mode: 'enforce',
        checkCommand: ['node', 'check-long.mjs'],
        remediation: 'Fix the fixture.',
        selftest: {
          mode: 'fixture',
          command: ['node', 'check-long.mjs'],
          positiveArgs: ['good'],
          negativeArgs: ['bad'],
          negativeMustContain: 'expected-finding-at-tail',
        },
      },
    ],
    files: [],
  });
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const results = runSelftests(root);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.passed, true);
  const negativeOutput = results[0]?.checks[1]?.output ?? '';
  assert.equal(negativeOutput.length < 4_100, true);
  assert.equal(negativeOutput.endsWith('…'), true);
});

test('npm commands use npx --no-install and pnpm CI pins a pnpm version', (t) => {
  assert.deepEqual(executableCommand('npm', 'oxlint', '.'), ['npx', '--no-install', 'oxlint', '.']);
  assert.deepEqual(executableCommand('pnpm', 'oxlint', '.'), ['pnpm', 'exec', 'oxlint', '.']);

  const npmRoot = makeTypeScriptProject(t);
  const npmPackage = JSON.parse(readFileSync(join(npmRoot, 'package.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  delete npmPackage.packageManager;
  writeFileSync(join(npmRoot, 'package.json'), `${JSON.stringify(npmPackage, null, 2)}\n`);
  writeFileSync(join(npmRoot, 'package-lock.json'), '{}\n');
  initializeProject(npmRoot);
  const npmHook = readFileSync(join(npmRoot, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(npmHook.includes('npx --no-install oxlint .'), true);
  assert.equal(
    readFileSync(join(npmRoot, '.prettierignore'), 'utf8').includes('package-lock.json'),
    true,
  );

  const pnpmRoot = makeTypeScriptProject(t);
  initializeProject(pnpmRoot);
  const pinnedCi = readFileSync(join(pnpmRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(pinnedCi.includes('version: 12.6.0'), true);
  assert.equal(pinnedCi.includes('run_install: false'), true);

  const unpinnedRoot = makeTypeScriptProject(t);
  const unpinnedPackage = JSON.parse(
    readFileSync(join(unpinnedRoot, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  delete unpinnedPackage.packageManager;
  writeFileSync(
    join(unpinnedRoot, 'package.json'),
    `${JSON.stringify(unpinnedPackage, null, 2)}\n`,
  );
  writeFileSync(join(unpinnedRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  initializeProject(unpinnedRoot);
  const fallbackCi = readFileSync(join(unpinnedRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(fallbackCi.includes('version: 10'), true);
});

test('audit detects lost executable bits on generated hooks', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  chmodSync(join(root, '.githooks', 'pre-commit'), 0o644);

  const report = auditProject(root);
  assert.equal(
    report.findings.some(
      (f) => f.code === 'file-mode-mismatch' && f.path === '.githooks/pre-commit',
    ),
    true,
  );
});

test('selftest supports filtering by manifest constraint ids', (t) => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(
    join(root, 'check.mjs'),
    "if (process.argv[2] === 'bad') { console.error('bad hit'); process.exit(1); }\n",
  );
  initializeProject(root, { constraints: ['ts/lint'] });
  const manifest = readManifest(root);
  const baseConstraint = {
    title: 'A',
    category: 'style' as const,
    stages: ['pre-commit'] as const,
    mode: 'enforce' as const,
    checkCommand: ['node', 'check.mjs'],
    remediation: 'fix',
    selftest: {
      mode: 'fixture' as const,
      command: ['node', 'check.mjs'],
      positiveArgs: ['good'],
      negativeArgs: ['bad'],
      negativeMustContain: 'bad hit',
    },
  };
  manifest.constraints = [
    { ...baseConstraint, id: 'custom/a', stages: [...baseConstraint.stages] },
    { ...baseConstraint, id: 'custom/b', stages: [...baseConstraint.stages] },
  ];
  manifest.files = [];
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const filtered = runSelftests(root, ['custom/b']);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.constraintId, 'custom/b');
  assert.equal(filtered[0]?.passed, true);
  assert.throws(
    () => runSelftests(root, ['missing']),
    (error: unknown) => hasErrorCode(error, 'unknown-constraint'),
  );
  assert.throws(
    () => runSelftests(root, []),
    (error: unknown) => hasErrorCode(error, 'constraint-selection-empty'),
  );
});
