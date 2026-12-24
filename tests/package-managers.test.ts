import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import prettier from 'prettier';
import { buildProjectPlan } from '../src/app/plan.ts';
import { initializeProject } from '../src/app/init.ts';
import { auditProject } from '../src/app/audit.ts';
import { detectProject } from '../src/core/project.ts';
import { readManifest } from '../src/core/manifest.ts';
import { executableCommand } from '../src/adapters/typescript/templates.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { makeTypeScriptProject } from './helpers.ts';
import type { PackageManagerName } from '../src/core/types.ts';

const PRETTIER_OPTIONS = {
  singleQuote: true,
  trailingComma: 'all' as const,
  printWidth: 100,
};

function setPackageManagerField(root: string, packageManager: PackageManagerName, version: string) {
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  pkg.packageManager = `${packageManager}@${version}`;
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

function clearPackageManagerField(root: string) {
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  delete pkg.packageManager;
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

test('executableCommand prefixes fail fast on missing binaries for npm and bun', () => {
  assert.deepEqual(executableCommand('pnpm', 'oxlint', '.'), ['pnpm', 'exec', 'oxlint', '.']);
  assert.deepEqual(executableCommand('npm', 'oxlint', '.'), ['npx', '--no-install', 'oxlint', '.']);
  assert.deepEqual(executableCommand('yarn', 'oxlint', '.'), ['yarn', 'oxlint', '.']);
  assert.deepEqual(executableCommand('bun', 'oxlint', '.'), [
    'bunx',
    '--no-install',
    'oxlint',
    '.',
  ]);
});

test('detectProject detects yarn and bun from packageManager field and lockfiles', (t) => {
  const yarnRoot = makeTypeScriptProject(t);
  setPackageManagerField(yarnRoot, 'yarn', '4.19.0');
  assert.equal(detectProject(yarnRoot).packageManager, 'yarn');

  const lockOnlyYarn = makeTypeScriptProject(t);
  clearPackageManagerField(lockOnlyYarn);
  writeFileSync(join(lockOnlyYarn, 'yarn.lock'), '', 'utf8');
  assert.equal(detectProject(lockOnlyYarn).packageManager, 'yarn');

  const bunRoot = makeTypeScriptProject(t);
  setPackageManagerField(bunRoot, 'bun', '1.5.0');
  assert.equal(detectProject(bunRoot).packageManager, 'bun');

  const lockOnlyBun = makeTypeScriptProject(t);
  clearPackageManagerField(lockOnlyBun);
  writeFileSync(join(lockOnlyBun, 'bun.lock'), '{}', 'utf8');
  assert.equal(detectProject(lockOnlyBun).packageManager, 'bun');

  writeFileSync(join(lockOnlyBun, 'bun.lockb'), Buffer.from([0, 1, 2]));
  assert.equal(detectProject(lockOnlyBun).packageManager, 'bun');
});

test('yarn plan and init render yarn commands and corepack CI with berry vs classic install flags', async (t) => {
  const root = makeTypeScriptProject(t);
  setPackageManagerField(root, 'yarn', '4.19.0');

  const plan = buildProjectPlan(root, { constraints: ['ts/lint', 'ts/typecheck'] });
  assert.equal(detectProject(root).packageManager, 'yarn');
  assert.match(plan.projectPlan.installCommand ?? '', /^yarn add -D /);

  initializeProject(root, {
    constraints: ['ts/lint', 'ts/typecheck'],
    installHooks: false,
  });

  const manifest = readManifest(root);
  assert.equal(manifest.project.packageManager, 'yarn');
  assert.deepEqual(
    manifest.constraints.map((c) => c.checkCommand),
    [
      ['yarn', 'oxlint', '.'],
      ['yarn', 'tsc', '--noEmit'],
    ],
  );

  const hook = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
  assert.ok(hook.includes('yarn oxlint .\n'));
  assert.equal(hook.includes('npx'), false);

  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(ci.includes('- run: corepack enable\n'), true);
  assert.equal(ci.includes('cache: yarn\n'), true);
  assert.equal(ci.includes('- run: yarn install --immutable\n'), true);
  assert.equal(ci.includes('- run: yarn oxlint .\n'), true);
  assert.equal(ci.includes('- run: yarn tsc --noEmit\n'), true);
  assert.equal(ci.includes('pnpm/action-setup'), false);
  assert.equal(await prettier.check(ci, { ...PRETTIER_OPTIONS, parser: 'yaml' }), true);

  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
  assert.equal(
    audit.findings.some((f) => f.code === 'wiring-not-found'),
    false,
  );

  const classicRoot = makeTypeScriptProject(t);
  setPackageManagerField(classicRoot, 'yarn', '1.22.22');
  initializeProject(classicRoot, {
    constraints: ['ts/lint'],
    report: ['ts/lint'],
    installHooks: false,
  });
  const classicCi = readFileSync(join(classicRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(classicCi.includes('- run: yarn install --frozen-lockfile\n'), true);
  assert.equal(classicCi.includes('--immutable'), false);
  assert.equal(classicCi.includes('- run: yarn oxlint .\n'), true);
  assert.equal(classicCi.includes('|| true'), false);
  assert.equal(classicCi.includes('continue-on-error: true\n'), true);
  const classicHook = readFileSync(join(classicRoot, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(classicHook.includes('yarn oxlint . || true\n'), true);
});

test('bun init renders bunx --no-install wiring and setup-bun CI that pass audit wiring checks', async (t) => {
  const root = makeTypeScriptProject(t);
  setPackageManagerField(root, 'bun', '1.5.0');

  const plan = buildProjectPlan(root, { constraints: ['ts/lint'] });
  assert.equal(plan.projectPlan.installCommand, 'bun add -d oxlint');

  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });
  const manifest = readManifest(root);
  assert.equal(manifest.project.packageManager, 'bun');
  assert.deepEqual(manifest.constraints[0]?.checkCommand, ['bunx', '--no-install', 'oxlint', '.']);

  const hook = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(hook.includes('bunx --no-install oxlint .\n'), true);

  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(ci.includes('uses: actions/setup-node@v4\n'), true);
  assert.equal(ci.includes('node-version: 24\n'), true);
  assert.equal(ci.includes('uses: oven-sh/setup-bun@v2\n'), true);
  assert.equal(ci.includes('- run: bun install --frozen-lockfile\n'), true);
  assert.equal(ci.includes('- run: bunx --no-install oxlint .\n'), true);
  assert.equal(ci.includes('pnpm/action-setup'), false);
  assert.equal(await prettier.check(ci, { ...PRETTIER_OPTIONS, parser: 'yaml' }), true);

  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
});

test('yarn and bun support ratchet mode wiring through the baseline wrapper', (t) => {
  for (const [pm, version] of [
    ['yarn', '4.19.0'],
    ['bun', '1.5.0'],
  ] as const) {
    const root = makeTypeScriptProject(t);
    setPackageManagerField(root, pm, version);
    initializeProject(root, {
      constraints: ['ts/lint'],
      ratchet: ['ts/lint'],
      installHooks: false,
    });

    const hook = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
    assert.equal(hook.includes('node scripts/harness-ratchet.mjs'), true);
    const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.equal(ci.includes('node scripts/harness-ratchet.mjs'), true);

    const audit = auditProject(root);
    assert.ok(audit.summary.errors > 0);
    assert.ok(
      audit.findings
        .filter((f) => f.severity === 'error')
        .every((f) => f.code === 'baseline-missing'),
      `unexpected audit errors for ${pm}: ${JSON.stringify(audit.findings)}`,
    );
  }
});

test('generated oxlint and prettier configs ignore Yarn .yarn artifacts', () => {
  const oxlintTemplate = typescriptAdapter.template('ts/oxlint');
  const prettierIgnoreTemplate = typescriptAdapter.template('ts/prettier-ignore');
  assert.ok(oxlintTemplate);
  assert.ok(prettierIgnoreTemplate);

  const oxlint = JSON.parse(
    oxlintTemplate.render({ projectName: 'x', packageManager: 'yarn' }),
  ) as {
    ignorePatterns: string[];
  };
  assert.equal(oxlint.ignorePatterns.includes('**/.yarn/**'), true);

  const ignoreLines = prettierIgnoreTemplate
    .render({ projectName: 'x', packageManager: 'yarn' })
    .split('\n');
  assert.equal(ignoreLines.includes('.yarn'), true);
});
