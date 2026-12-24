import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import prettier from 'prettier';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import type { PackageManagerName } from '../src/core/types.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const ID = 'ts/playwright-evaluation';
const PACKAGE = '@playwright/test';

const CONFIG_PATH = 'playwright.harness.config.ts';
const EXAMPLE_SPEC = 'e2e/example.spec.ts';
const FIXTURE_DIR = '.harness/fixtures/playwright';
const FIXTURE_CONFIG = `${FIXTURE_DIR}/playwright.config.ts`;
const FIXTURE_SERVER = `${FIXTURE_DIR}/server.mjs`;
const GOOD_SPEC = `${FIXTURE_DIR}/good.spec.ts`;
const BAD_SPEC = `${FIXTURE_DIR}/bad.spec.ts`;

const EXPECTED_PATHS = [
  CONFIG_PATH,
  EXAMPLE_SPEC,
  FIXTURE_CONFIG,
  FIXTURE_SERVER,
  GOOD_SPEC,
  BAD_SPEC,
];

function setPackageManagerField(root: string, packageManager: PackageManagerName, version: string) {
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  pkg.packageManager = `${packageManager}@${version}`;
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

function declarePlaywrightPackage(root: string) {
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as {
    devDependencies?: Record<string, string>;
    [key: string]: unknown;
  };
  pkg.devDependencies = { ...pkg.devDependencies, [PACKAGE]: '^1.50.0' };
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

function projectPrettierOptions() {
  return { semi: true, singleQuote: true, trailingComma: 'all' as const, printWidth: 100 };
}

test('ts/playwright-evaluation catalog metadata, files, and preset exclusion', (t) => {
  for (const preset of typescriptAdapter.presets) {
    assert.equal(preset.constraints.includes(ID), false, `${preset.name} must not include ${ID}`);
  }

  const root = makeTypeScriptProject(t);
  const defaultPlan = buildProjectPlan(root);
  assert.equal(defaultPlan.projectPlan.preset, 'minimal');
  assert.equal(defaultPlan.projectPlan.constraints.length, 7);
  assert.equal(
    defaultPlan.projectPlan.constraints.some((c) => c.id === ID),
    false,
  );
  assert.equal(defaultPlan.projectPlan.requiredPackages.includes(PACKAGE), false);
  assert.deepEqual(
    defaultPlan.projectPlan.files.filter((f) => EXPECTED_PATHS.includes(f.path)),
    [],
  );

  const govPlan = buildProjectPlan(root, { preset: 'governance' });
  assert.equal(govPlan.projectPlan.preset, 'governance');
  assert.equal(
    govPlan.projectPlan.constraints.some((c) => c.id === ID),
    false,
  );
  assert.equal(govPlan.projectPlan.requiredPackages.includes(PACKAGE), false);

  const catalog = typescriptAdapter.catalogConstraints({ ...projectFacts(root) });
  const def = catalog.find((c) => c.id === ID);
  assert.ok(def);
  assert.equal(def.category, 'test');
  assert.deepEqual(def.stages, []);
  assert.equal(def.mode, 'enforce');
  assert.deepEqual(def.packages, [PACKAGE]);
  assert.equal(def.ratchetExtractor, undefined);
  assert.deepEqual(def.files, EXPECTED_PATHS);
  assert.deepEqual(def.checkCommand, [
    'pnpm',
    'exec',
    'playwright',
    'test',
    '--config',
    CONFIG_PATH,
  ]);
  assert.deepEqual(def.selftest, {
    mode: 'fixture',
    command: ['pnpm', 'exec', 'playwright', 'test', '--config', FIXTURE_CONFIG],
    positiveArgs: [GOOD_SPEC],
    negativeArgs: [BAD_SPEC],
    negativeMustContain: 'Intentional missing heading',
  });
});

function projectFacts(root: string) {
  return {
    root,
    name: 'temp-project',
    stack: 'typescript-node' as const,
    packageManager: 'pnpm' as const,
    hasPackageJson: true,
    hasTsconfig: false,
    hasGit: false,
    existingFiles: [],
    ciFiles: [],
  };
}

test('plan renders all four PM prefixes and filters packages/files', (t) => {
  const cases: Array<{ pm: PackageManagerName; version: string; prefix: string[] }> = [
    { pm: 'pnpm', version: '12.6.0', prefix: ['pnpm', 'exec'] },
    { pm: 'npm', version: '10.9.2', prefix: ['npx', '--no-install'] },
    { pm: 'yarn', version: '4.19.0', prefix: ['yarn'] },
    { pm: 'bun', version: '1.5.0', prefix: ['bunx', '--no-install'] },
  ];

  for (const entry of cases) {
    const root = makeTypeScriptProject(t);
    setPackageManagerField(root, entry.pm, entry.version);
    const { projectPlan } = buildProjectPlan(root, { constraints: [ID] });
    assert.equal(projectPlan.preset, 'custom');
    assert.deepEqual(projectPlan.requiredPackages, [PACKAGE]);
    assert.ok(projectPlan.installCommand?.includes(PACKAGE));
    assert.equal(projectPlan.constraints[0]?.mode, 'enforce');
    assert.deepEqual(projectPlan.constraints[0]?.stages, []);
    assert.deepEqual(projectPlan.constraints[0]?.checkCommand, [
      ...entry.prefix,
      'playwright',
      'test',
      '--config',
      CONFIG_PATH,
    ]);
    assert.deepEqual(projectPlan.constraints[0]?.selftest.command, [
      ...entry.prefix,
      'playwright',
      'test',
      '--config',
      FIXTURE_CONFIG,
    ]);
    assert.deepEqual(
      projectPlan.files.map((f) => f.path),
      EXPECTED_PATHS,
    );
  }

  const combinedRoot = makeTypeScriptProject(t);
  const combined = buildProjectPlan(combinedRoot, { constraints: ['ts/lint', ID] });
  assert.deepEqual(combined.projectPlan.requiredPackages, ['oxlint', PACKAGE]);
  assert.equal(
    combined.projectPlan.files.some(
      (f) => f.path === 'vitest.config.ts' || f.path === 'tsconfig.json',
    ),
    false,
  );
});

test('stages/modes: report and no-ci keep stages empty without hook/CI or report-mode warning; ratchet rejected', (t) => {
  const root = makeTypeScriptProject(t);
  declarePlaywrightPackage(root);
  const reportNoCi = buildProjectPlan(root, {
    constraints: ['ts/lint', ID],
    report: [ID],
    noCi: true,
  });
  const pwReport = reportNoCi.projectPlan.constraints.find((c) => c.id === ID);
  assert.equal(pwReport?.mode, 'report');
  assert.deepEqual(pwReport?.stages, []);

  initializeProject(root, {
    constraints: [ID],
    report: [ID],
    noCi: true,
    installHooks: false,
  });
  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'custom');
  assert.equal(manifest.hooks, undefined);
  assert.deepEqual(manifest.constraints[0]?.stages, []);
  assert.equal(manifest.constraints[0]?.mode, 'report');
  assert.equal(manifest.files.length, 6);
  assert.equal(existsSync(join(root, '.githooks')), false);
  assert.equal(existsSync(join(root, '.github')), false);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const soloNoCiRoot = makeTypeScriptProject(t);
  const soloNoCi = buildProjectPlan(soloNoCiRoot, { constraints: [ID], noCi: true });
  const soloBase = buildProjectPlan(soloNoCiRoot, { constraints: [ID] });
  assert.deepEqual(soloNoCi.projectPlan.files, soloBase.projectPlan.files);
  assert.deepEqual(soloNoCi.projectPlan.constraints[0]?.stages, []);

  assert.throws(
    () => buildProjectPlan(root, { constraints: [ID], ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
  assert.throws(
    () => initializeProject(makeTypeScriptProject(t), { constraints: [ID], ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );

  const baseRoot = makeTypeScriptProject(t);
  initializeProject(baseRoot, { constraints: ['ts/lint'], installHooks: false });
  assert.throws(
    () => planAdd(baseRoot, { constraints: [ID], ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
  const pwInitRoot = makeTypeScriptProject(t);
  initializeProject(pwInitRoot, { constraints: [ID], installHooks: false });
  const m = readManifest(pwInitRoot);
  assert.throws(
    () => validateManifest({ ...m, constraints: [{ ...m.constraints[0]!, mode: 'ratchet' }] }),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('generated config, example, and fixture template contents are offline-clean and non-polluting', async (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID, 'ts/typecheck'], installHooks: false });

  for (const path of EXPECTED_PATHS) {
    assert.equal(existsSync(join(root, path)), true, `missing generated file ${path}`);
  }
  const manifest = readManifest(root);
  for (const path of [CONFIG_PATH, EXAMPLE_SPEC]) {
    assert.equal(manifest.files.find((f) => f.path === path)?.ownership, 'seeded', path);
  }
  for (const path of [FIXTURE_CONFIG, FIXTURE_SERVER, GOOD_SPEC, BAD_SPEC]) {
    const entry = manifest.files.find((f) => f.path === path);
    assert.equal(entry?.ownership, 'managed', path);
  }

  const harnessConfig = readFileSync(join(root, CONFIG_PATH), 'utf8');
  assert.match(harnessConfig, /defineConfig\(\{/);
  assert.equal(harnessConfig.includes("testDir: './e2e'"), true);
  assert.equal(
    harnessConfig.includes("outputDir: './node_modules/.cache/harness-playwright/project'"),
    true,
  );
  assert.equal(harnessConfig.includes("reporter: 'list'"), true);
  assert.equal(
    harnessConfig.includes(
      "baseURL: process.env.HARNESS_EVALUATION_BASE_URL ?? 'http://127.0.0.1:3000'",
    ),
    true,
  );
  assert.equal(harnessConfig.includes("trace: 'retain-on-failure'"), true);
  assert.equal(harnessConfig.includes("screenshot: 'only-on-failure'"), true);
  assert.equal(harnessConfig.includes('webServer'), false);
  assert.equal(harnessConfig.includes('html'), false);

  const example = readFileSync(join(root, EXAMPLE_SPEC), 'utf8');
  assert.equal(example.includes("await page.goto('/');"), true);
  assert.equal(example.includes('toBeVisible()'), true);
  assert.equal(example.includes('Harness evaluation ready'), false);
  assert.equal(EXAMPLE_SPEC.endsWith('.test.ts'), false);
  assert.equal(EXAMPLE_SPEC.endsWith('.spec.ts'), true);

  const tsconfigText = readFileSync(join(root, 'tsconfig.json'), 'utf8');
  assert.equal(tsconfigText.includes('e2e'), false);
  assert.equal(tsconfigText.includes('playwright'), false);
  assert.equal(tsconfigText.includes('src/**/*.ts'), true);

  const vitestConfig = typescriptAdapter.template('ts/vitest')!.render({
    projectName: 'x',
    packageManager: 'pnpm',
  });
  assert.equal(vitestConfig.includes("include: ['src/**/*.test.ts']"), true);
  assert.equal(vitestConfig.includes('e2e'), false);
  assert.equal(vitestConfig.includes('spec'), false);

  const fixtureConfig = readFileSync(join(root, FIXTURE_CONFIG), 'utf8');
  assert.equal(fixtureConfig.includes('import.meta'), false);
  assert.equal(fixtureConfig.includes('__dirname'), false);
  assert.equal(fixtureConfig.includes('fileURLToPath'), false);
  assert.equal(fixtureConfig.includes("from 'node:path'"), true);
  assert.equal(
    fixtureConfig.includes("resolve(process.cwd(), '.harness/fixtures/playwright')"),
    true,
  );
  assert.equal(
    fixtureConfig.includes(
      "resolve(process.cwd(), 'node_modules/.cache/harness-playwright/fixtures')",
    ),
    true,
  );
  assert.equal(fixtureConfig.includes('workers: 1'), true);
  assert.equal(fixtureConfig.includes("reporter: 'list'"), true);
  assert.equal(fixtureConfig.includes("browserName: 'chromium'"), true);
  assert.equal(fixtureConfig.includes('headless: true'), true);
  assert.equal(fixtureConfig.includes('reuseExistingServer: false'), true);
  assert.equal(fixtureConfig.includes('http://127.0.0.1:4179'), true);
  assert.equal(fixtureConfig.includes('server.mjs'), true);

  const server = readFileSync(join(root, FIXTURE_SERVER), 'utf8');
  assert.equal(server.includes("from 'node:http'"), true);
  assert.equal(server.includes("const HOST = '127.0.0.1'"), true);
  assert.equal(server.includes('const PORT = 4179'), true);
  assert.equal(server.includes('<h1>Harness evaluation ready</h1>'), true);
  assert.equal(server.includes('0.0.0.0'), false);

  const good = readFileSync(join(root, GOOD_SPEC), 'utf8');
  assert.equal(good.includes("name: 'Harness evaluation ready'"), true);
  const bad = readFileSync(join(root, BAD_SPEC), 'utf8');
  assert.equal(bad.includes("'Intentional missing heading'"), true);
  assert.equal(
    /test\(['"][^'"]*Intentional missing heading/.test(bad),
    false,
    'test title must not contain negativeMustContain literal (avoids false match on launch error)',
  );

  for (const path of EXPECTED_PATHS) {
    const parser = path.endsWith('.mjs') ? 'babel' : 'typescript';
    assert.equal(
      await prettier.check(readFileSync(join(root, path), 'utf8'), {
        ...projectPrettierOptions(),
        parser,
      }),
      true,
      `expected Prettier-clean file: ${path}`,
    );
  }
});

test('add and retire leave hooks/CI bytes unchanged, handle files ownership, and report removedPackages without uninstalling', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  assert.equal(existsSync(join(root, CONFIG_PATH)), false);

  const hookBefore = readFileSync(join(root, '.githooks/pre-commit'), 'utf8');
  const prePushBefore = readFileSync(join(root, '.githooks/pre-push'), 'utf8');
  const ciBefore = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const lintConfigBefore = readFileSync(join(root, '.oxlintrc.json'), 'utf8');
  const prettierIgnoreBefore = readFileSync(join(root, '.prettierignore'), 'utf8');
  const vitestBefore = readFileSync(join(root, 'vitest.config.ts'), 'utf8');

  const dry = planAdd(root, { constraints: [ID], installHooks: false });
  assert.deepEqual(dry.requiredPackages, [PACKAGE]);
  assert.deepEqual(dry.missingPackages, [PACKAGE]);
  assert.equal(dry.installCommand, `pnpm add -D ${PACKAGE}`);
  assert.equal(existsSync(join(root, CONFIG_PATH)), false);

  applyAdd(dry);
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(readManifest(root).constraints.length, 8);
  assert.equal(readFileSync(join(root, '.githooks/pre-commit'), 'utf8'), hookBefore);
  assert.equal(readFileSync(join(root, '.githooks/pre-push'), 'utf8'), prePushBefore);
  assert.equal(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'), ciBefore);
  assert.equal(readFileSync(join(root, '.oxlintrc.json'), 'utf8'), lintConfigBefore);
  assert.equal(readFileSync(join(root, '.prettierignore'), 'utf8'), prettierIgnoreBefore);
  assert.equal(readFileSync(join(root, 'vitest.config.ts'), 'utf8'), vitestBefore);

  declarePlaywrightPackage(root);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const dryRetire = planRetire(root, { constraints: [ID] });
  assert.equal(dryRetire.removedPackages.includes(PACKAGE), true);
  const retired = applyRetire(planRetire(root, { constraints: [ID] }));
  for (const path of [FIXTURE_CONFIG, FIXTURE_SERVER, GOOD_SPEC, BAD_SPEC]) {
    assert.equal(existsSync(join(root, path)), false, `managed fixture should be deleted: ${path}`);
  }
  for (const path of [CONFIG_PATH, EXAMPLE_SPEC]) {
    assert.equal(existsSync(join(root, path)), true, `seeded file should stay: ${path}`);
    assert.equal(
      readManifest(root).files.some((f) => f.path === path),
      false,
    );
  }
  assert.equal(retired.manifest.preset, 'minimal');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(readFileSync(join(root, '.githooks/pre-commit'), 'utf8'), hookBefore);
  assert.equal(readFileSync(join(root, '.githooks/pre-push'), 'utf8'), prePushBefore);
  assert.equal(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'), ciBefore);

  const pkgAfter = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  assert.equal(pkgAfter.devDependencies[PACKAGE], '^1.50.0', 'retire never uninstalls packages');
});
