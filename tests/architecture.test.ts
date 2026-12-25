import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { applyBaseline, planBaseline } from '../src/app/baseline.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { runCommand } from '../src/core/commands.ts';
import { readManifest } from '../src/core/manifest.ts';
import { RATCHET_WRAPPER_PATH, ratchetWrapperCommand } from '../src/core/ratchet.ts';
import { PROJECT_ROOT, makeTypeScriptProject } from './helpers.ts';

const ID = 'ts/architecture';
const CONFIG_PATH = '.harness/architecture.json';
const SCRIPT_PATH = 'scripts/check-architecture.mjs';
const PRE_PUSH_PATH = '.githooks/pre-push';
const CI_PATH = '.github/workflows/ci.yml';
const FIXTURES = [
  '.harness/fixtures/architecture/fixture.json',
  '.harness/fixtures/architecture/good/src/core/index.ts',
  '.harness/fixtures/architecture/good/src/app/index.ts',
  '.harness/fixtures/architecture/bad/src/core/index.ts',
  '.harness/fixtures/architecture/bad/src/app/index.ts',
];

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

test('ts/architecture is opt-in and filters files, packages, stages, and modes', () => {
  const facts = factsFor();
  const def = typescriptAdapter
    .catalogConstraints(facts)
    .find((constraint) => constraint.id === ID);
  assert.ok(def);
  assert.equal(def.category, 'architecture');
  assert.deepEqual(def.stages, ['pre-push', 'ci']);
  assert.equal(def.mode, 'enforce');
  assert.equal(def.ratchetExtractor, 'architecture');
  assert.deepEqual(def.checkCommand, ['node', SCRIPT_PATH]);
  assert.deepEqual(def.packages, ['typescript@^6.0.3']);
  assert.equal(def.selftest.mode, 'fixture');
  assert.equal(def.selftest.negativeMustContain, 'architecture rule "core-is-independent"');

  for (const preset of typescriptAdapter.presets) {
    assert.equal(preset.constraints.includes(ID), false);
  }
  const minimal = typescriptAdapter.buildPlan(facts);
  assert.equal(minimal.preset, 'minimal');
  assert.equal(
    minimal.constraints.some((constraint) => constraint.id === ID),
    false,
  );
  assert.equal(
    minimal.files.some((file) => file.path === SCRIPT_PATH),
    false,
  );

  const solo = typescriptAdapter.buildPlan(facts, { constraints: [ID] });
  assert.equal(solo.preset, 'custom');
  assert.deepEqual(solo.requiredPackages, ['typescript@^6.0.3']);
  assert.deepEqual(
    solo.files.map((file) => file.path).sort(),
    [CONFIG_PATH, SCRIPT_PATH, PRE_PUSH_PATH, CI_PATH, ...FIXTURES].sort(),
  );
  assert.equal(solo.files.find((file) => file.path === CONFIG_PATH)?.ownership, 'seeded');
  assert.equal(solo.files.find((file) => file.path === SCRIPT_PATH)?.mode, 0o755);

  const noCi = typescriptAdapter.buildPlan(facts, { constraints: [ID], noCi: true });
  assert.deepEqual(noCi.constraints[0]?.stages, ['pre-push']);
  assert.equal(
    noCi.files.some((file) => file.path === CI_PATH),
    false,
  );

  const report = typescriptAdapter.buildPlan(facts, { constraints: [ID], report: [ID] });
  assert.equal(report.constraints[0]?.mode, 'report');
  const ratchet = typescriptAdapter.buildPlan(facts, { constraints: [ID], ratchet: [ID] });
  assert.equal(ratchet.constraints[0]?.mode, 'ratchet');
  assert.equal(
    ratchet.files.some((file) => file.path === RATCHET_WRAPPER_PATH),
    true,
  );
});

test('init wires architecture checks and preserves an existing seeded rule config', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'custom');
  assert.deepEqual(
    manifest.constraints.map((constraint) => constraint.id),
    [ID],
  );
  assert.equal(existsSync(join(root, SCRIPT_PATH)), true);
  assert.notEqual(statSync(join(root, SCRIPT_PATH)).mode & 0o111, 0);
  const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8')) as {
    version: number;
    rules: Array<{ name: string; from: string; forbid: string[] }>;
  };
  assert.equal(config.version, 1);
  assert.deepEqual(
    config.rules.map((rule) => rule.name),
    ['core-is-independent', 'app-does-not-depend-on-cli', 'adapters-depend-downward'],
  );
  assert.equal(
    readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes(`\nnode ${SCRIPT_PATH}\n`),
    true,
  );
  assert.equal(
    readFileSync(join(root, CI_PATH), 'utf8').includes(`- run: node ${SCRIPT_PATH}\n`),
    true,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const existingRoot = makeTypeScriptProject(t);
  const existing = '{"version":1,"rules":[]}\n';
  mkdirSync(join(existingRoot, '.harness'), { recursive: true });
  writeFileSync(join(existingRoot, CONFIG_PATH), existing);
  const result = initializeProject(existingRoot, { constraints: [ID], installHooks: false });
  assert.deepEqual(result.skipped, [CONFIG_PATH]);
  assert.equal(readFileSync(join(existingRoot, CONFIG_PATH), 'utf8'), existing);
  assert.equal(
    readManifest(existingRoot).files.some((file) => file.path === CONFIG_PATH),
    false,
  );
  assert.deepEqual(auditProject(existingRoot).summary, { errors: 0, warnings: 0, info: 0 });
});

test('architecture supports report, enforce, and ratchet mode switches', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });

  applyUpgrade(planUpgrade(root, { report: [ID] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'report');
  assert.equal(
    readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes(`node ${SCRIPT_PATH} || true`),
    true,
  );
  assert.equal(auditProject(root).summary.warnings, 1);

  applyUpgrade(planUpgrade(root, { enforce: [ID] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const ratchetPlan = planUpgrade(root, { ratchet: [ID] });
  assert.equal(ratchetPlan.manifest?.constraints[0]?.mode, 'ratchet');
  assert.equal(
    ratchetPlan.manifest?.files.some((file) => file.path === RATCHET_WRAPPER_PATH),
    true,
  );
  const applied = applyUpgrade(ratchetPlan);
  assert.equal(applied.audit.summary.errors > 0, true);
  assert.equal(
    applied.audit.findings
      .filter((finding) => finding.severity === 'error')
      .every((finding) => finding.code === 'baseline-missing'),
    true,
  );
  const prePush = readFileSync(join(root, PRE_PUSH_PATH), 'utf8');
  assert.equal(prePush.includes('--extractor architecture'), true);
  assert.equal(prePush.includes(`node ${SCRIPT_PATH} || true`), false);

  applyUpgrade(planUpgrade(root, { enforce: [ID] }));
  assert.equal(readManifest(root).baseline, undefined);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('add and retire architecture manage generated files and preserve seeded rules', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'], installHooks: false });
  const upgrade = planUpgrade(root);
  assert.equal(
    upgrade.suggestions.some((suggestion) => suggestion.constraintId === ID),
    true,
  );

  applyAdd(planAdd(root, { constraints: [ID] }));
  assert.equal(readManifest(root).constraints.length, 2);
  assert.equal(existsSync(join(root, SCRIPT_PATH)), true);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const retired = applyRetire(planRetire(root, { constraints: [ID] }));
  assert.equal(existsSync(join(root, SCRIPT_PATH)), false);
  for (const fixture of FIXTURES) assert.equal(existsSync(join(root, fixture)), false);
  assert.equal(existsSync(join(root, CONFIG_PATH)), true);
  assert.equal(
    retired.left.some((item) => item.path === CONFIG_PATH),
    true,
  );
  assert.equal(
    readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes('check-architecture'),
    false,
  );
  assert.equal(readFileSync(join(root, PRE_PUSH_PATH), 'utf8').includes('tsc --noEmit'), true);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const readd = planAdd(root, { constraints: [ID] });
  assert.deepEqual(readd.skipped, [CONFIG_PATH]);
  applyAdd(readd);
  assert.equal(readFileSync(join(root, CONFIG_PATH), 'utf8').length > 0, true);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

const FIXTURE_TYPESCRIPT = join(
  PROJECT_ROOT,
  'fixtures',
  'ts-minimal',
  'node_modules',
  'typescript',
);

function makeRealScriptProject(
  t: TestContext,
  options: { ratchet?: boolean } = {},
): string | undefined {
  if (!existsSync(join(FIXTURE_TYPESCRIPT, 'package.json'))) {
    t.skip('fixture typescript@6.0.3 is not installed');
    return undefined;
  }
  const root = makeTypeScriptProject(t);
  if (options.ratchet) {
    initializeProject(root, { constraints: [ID], ratchet: [ID], installHooks: false });
  } else {
    initializeProject(root, { constraints: [ID], installHooks: false });
  }
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  try {
    symlinkSync(FIXTURE_TYPESCRIPT, join(root, 'node_modules', 'typescript'), 'dir');
  } catch {
    t.skip('cannot link fixture typescript into temporary project');
    return undefined;
  }
  return root;
}

function trySymlink(target: string, path: string): boolean {
  try {
    symlinkSync(target, path);
    return true;
  } catch {
    return false;
  }
}

test('architecture real script catches no-substitution templates, require, and import-equals forms', (t) => {
  const root = makeRealScriptProject(t);
  if (root === undefined) return;

  const positive = runCommand(root, [
    'node',
    SCRIPT_PATH,
    '--config',
    '.harness/fixtures/architecture/fixture.json',
    '.harness/fixtures/architecture/good/src',
  ]);
  assert.equal(positive.exitCode, 0, positive.stderr);

  const negative = runCommand(root, [
    'node',
    SCRIPT_PATH,
    '--config',
    '.harness/fixtures/architecture/fixture.json',
    '.harness/fixtures/architecture/bad/src',
  ]);
  assert.equal(negative.exitCode, 1);
  assert.equal(negative.stderr.includes('architecture rule "core-is-independent"'), true);
  const lines = negative.stderr.trim().split('\n');
  assert.equal(lines.length, 7, negative.stderr);
  for (const line of lines) {
    assert.equal(
      line.includes(
        'architecture rule "core-is-independent" forbids .harness/fixtures/architecture/bad/src/app/index.ts',
      ),
      true,
      line,
    );
  }
});

test('architecture real script realpaths existing paths, normalizes rule dirs, and bounds symlink loops', (t) => {
  const root = makeRealScriptProject(t);
  if (root === undefined) return;
  if (!trySymlink('app', join(root, 'src', 'alias-app'))) {
    return t.skip('directory symlink creation is not permitted');
  }

  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export const appValue = 1;\n');
  if (!trySymlink('..', join(root, 'src', 'app', 'loop'))) {
    return t.skip('directory symlink loop cannot be created');
  }
  trySymlink('self.ts', join(root, 'src', 'app', 'self-loop.ts'));

  writeFileSync(
    join(root, 'src', 'core', 'probe.ts'),
    [
      "import('../app/./index.ts');",
      "import('../alias-app/index.ts');",
      "import('../app/missing.ts');",
      'const name = "index"; import(`../app/${name}.ts`);',
      "require('node:fs');",
      '',
    ].join('\n'),
  );
  const customConfig = '.harness/custom-architecture.json';
  writeFileSync(
    join(root, customConfig),
    `${JSON.stringify({
      version: 1,
      rules: [
        { name: 'first-rule', from: 'src/./core/.', forbid: ['src//app/.'] },
        { name: 'second-rule', from: 'src//core/', forbid: ['./src/app/'] },
      ],
    })}\n`,
  );

  const result = runCommand(root, ['node', SCRIPT_PATH, '--config', customConfig]);
  assert.equal(result.exitCode, 1, result.stderr);
  const lines = result.stderr.trim().split('\n');
  assert.equal(lines.length, 6, result.stderr);
  assert.equal(lines.filter((line) => line.endsWith('forbids src/app/index.ts')).length, 4);
  assert.equal(lines.filter((line) => line.endsWith('forbids src/app/missing.ts')).length, 2);

  if (!trySymlink('core/probe.ts', join(root, 'src', 'alias-importer.ts'))) {
    return t.skip('file symlink creation is not permitted');
  }
  const aliasImporter = runCommand(root, [
    'node',
    SCRIPT_PATH,
    '--config',
    customConfig,
    'src/alias-importer.ts',
  ]);
  assert.equal(aliasImporter.exitCode, 1, aliasImporter.stderr);
  const aliasLines = aliasImporter.stderr.trim().split('\n');
  assert.equal(aliasLines.length, 6);
  assert.equal(
    aliasLines.every((line) => line.startsWith('src/core/probe.ts:')),
    true,
  );
});

test('architecture real script resolves case-alias imports when the filesystem is case-insensitive', (t) => {
  const root = makeRealScriptProject(t);
  if (root === undefined) return;

  const actualDir = join(root, 'src', 'AppCaseTarget');
  const aliasDir = join(root, 'src', 'appcasetarget');
  mkdirSync(actualDir, { recursive: true });
  writeFileSync(join(actualDir, 'index.ts'), 'export const appValue = 1;\n');
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(
    join(root, 'src', 'core', 'case-probe.ts'),
    "import '../appcasetarget/index.ts';\n",
  );

  let caseAliasWorks = false;
  try {
    caseAliasWorks =
      existsSync(join(aliasDir, 'index.ts')) &&
      realpathSync.native(aliasDir) === realpathSync.native(actualDir);
  } catch {
    caseAliasWorks = false;
  }
  if (!caseAliasWorks) return t.skip('filesystem does not provide a case-insensitive alias');

  const customConfig = '.harness/case-architecture.json';
  writeFileSync(
    join(root, customConfig),
    `${JSON.stringify({
      version: 1,
      rules: [{ name: 'case-rule', from: 'src/core', forbid: ['src/AppCaseTarget'] }],
    })}\n`,
  );
  const result = runCommand(root, ['node', SCRIPT_PATH, '--config', customConfig, 'src/core']);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr.trim().endsWith('forbids src/AppCaseTarget/index.ts'), true);
});

test('architecture real script rejects rule directories whose symlink alias resolves to the project root', (t) => {
  const root = makeRealScriptProject(t);
  if (root === undefined) return;
  if (!trySymlink('..', join(root, 'src', 'root-alias'))) {
    return t.skip('directory symlink creation is not permitted');
  }

  for (const [field, rule] of [
    ['rules[0].from', { name: 'root-from', from: 'src/root-alias', forbid: ['src/app'] }],
    ['rules[0].forbid[0]', { name: 'root-forbid', from: 'src/core', forbid: ['src/root-alias'] }],
  ] as const) {
    const configPath = `.harness/root-alias-${rule.name}.json`;
    writeFileSync(join(root, configPath), `${JSON.stringify({ version: 1, rules: [rule] })}\n`);
    const result = runCommand(root, ['node', SCRIPT_PATH, '--config', configPath]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr.includes(field + ' must not resolve to the project root'), true);
    assert.equal(result.stderr.includes('architecture rule'), false);
  }
});

test('architecture real script rejects rule directories whose symlink realpath escapes the project root', (t) => {
  const root = makeRealScriptProject(t);
  if (root === undefined) return;

  const outsideDir = mkdtempSync(join(tmpdir(), 'harness-kit-arch-outside-'));
  t.after(() => rmSync(outsideDir, { recursive: true, force: true }));
  mkdirSync(join(outsideDir, 'app'), { recursive: true });
  mkdirSync(join(outsideDir, 'core'), { recursive: true });
  writeFileSync(join(outsideDir, 'app', 'index.ts'), 'export const outsideApp = 1;\n');
  writeFileSync(join(outsideDir, 'core', 'probe.ts'), "import '../app/index.ts';\n");

  if (!trySymlink(outsideDir, join(root, 'src', 'outside-link'))) {
    t.skip('outside directory symlink creation is not permitted');
    return;
  }
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  mkdirSync(join(root, 'src', 'core'), { recursive: true });

  const forbidConfig = '.harness/outside-forbid-architecture.json';
  writeFileSync(
    join(root, forbidConfig),
    `${JSON.stringify({
      version: 1,
      rules: [{ name: 'outside-forbid', from: 'src/core', forbid: ['src/outside-link'] }],
    })}\n`,
  );
  const forbidResult = runCommand(root, ['node', SCRIPT_PATH, '--config', forbidConfig]);
  assert.equal(forbidResult.exitCode, 1);
  assert.equal(
    forbidResult.stderr.includes(
      'rules[0].forbid[0] must stay inside the project (even through a symlink alias)',
    ),
    true,
    forbidResult.stderr,
  );
  assert.equal(forbidResult.stderr.includes('architecture rule'), false);

  const fromConfig = '.harness/outside-from-architecture.json';
  writeFileSync(
    join(root, fromConfig),
    `${JSON.stringify({
      version: 1,
      rules: [{ name: 'outside-from', from: 'src/outside-link', forbid: ['src/app'] }],
    })}\n`,
  );
  for (const targets of [[], ['src/outside-link']]) {
    const fromResult = runCommand(root, ['node', SCRIPT_PATH, '--config', fromConfig, ...targets]);
    assert.equal(fromResult.exitCode, 1);
    assert.equal(
      fromResult.stderr.includes(
        'rules[0].from must stay inside the project (even through a symlink alias)',
      ),
      true,
      fromResult.stderr,
    );
    assert.equal(fromResult.stderr.includes('architecture rule'), false);
  }
});

test('architecture ratchet keeps hashes across equivalent specifiers with the real script and wrapper', (t) => {
  const root = makeRealScriptProject(t, { ratchet: true });
  if (root === undefined) return;

  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export const appValue = 1;\n');
  writeFileSync(join(root, 'src', 'app', 'other.ts'), 'export const other = 1;\n');
  const legacyPath = join(root, 'src', 'core', 'legacy.ts');
  writeFileSync(legacyPath, "import('../app/./index.ts');\n");

  applyBaseline(planBaseline(root));
  const constraint = readManifest(root).constraints[0]!;
  assert.equal(runCommand(root, ratchetWrapperCommand(constraint)).exitCode, 0);

  writeFileSync(
    legacyPath,
    [
      'export const before = 1;',
      'export const after = 2;',
      'export const load = () => import(`../app/index.ts`);',
      '',
    ].join('\n'),
  );
  const equivalent = runCommand(root, ratchetWrapperCommand(constraint));
  assert.equal(equivalent.exitCode, 0, equivalent.stderr);

  writeFileSync(legacyPath, "import('../app/other.ts');\n");
  const added = runCommand(root, ratchetWrapperCommand(constraint));
  assert.equal(added.exitCode, 1);
  assert.equal(added.stderr.includes('new violation'), true);
});
