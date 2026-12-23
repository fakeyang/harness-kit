import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import prettier from 'prettier';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { addText } from '../src/cli/format.ts';
import { planUpgrade } from '../src/app/upgrade.ts';
import { runCommand } from '../src/core/commands.ts';
import { readManifest } from '../src/core/manifest.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const PRETTIER_PROJECT_OPTIONS = {
  semi: true,
  singleQuote: true,
  trailingComma: 'all' as const,
  printWidth: 100,
};

test('governance preset initializes repo/agents-md without polluting default minimal', async (t) => {
  const defaultRoot = makeTypeScriptProject(t);
  const defaultPlan = buildProjectPlan(defaultRoot);
  assert.equal(defaultPlan.projectPlan.preset, 'minimal');
  assert.equal(defaultPlan.projectPlan.constraints.length, 6);
  assert.equal(defaultPlan.projectPlan.installCommand === null, false);
  initializeProject(defaultRoot, { installHooks: false });
  assert.equal(existsSync(join(defaultRoot, 'AGENTS.md')), false);
  assert.equal(existsSync(join(defaultRoot, 'scripts/check-agents-md.mjs')), false);

  const root = makeTypeScriptProject(t);
  const plan = buildProjectPlan(root, { preset: 'governance' });
  assert.equal(plan.projectPlan.preset, 'governance');
  assert.deepEqual(
    plan.projectPlan.constraints.map((c) => c.id),
    ['repo/agents-md'],
  );
  assert.deepEqual(plan.projectPlan.requiredPackages, []);
  assert.equal(plan.projectPlan.installCommand, null);
  const plannedPaths = plan.projectPlan.files.map((file) => file.path);
  assert.equal(plannedPaths.includes('AGENTS.md'), true);
  assert.equal(plannedPaths.includes('.githooks/pre-push'), true);
  assert.equal(plannedPaths.includes('.githooks/pre-commit'), false);

  const result = initializeProject(root, { preset: 'governance', installHooks: false });
  assert.equal(result.installCommand, null);
  assert.deepEqual(result.requiredPackages, []);
  assert.deepEqual(result.skipped, []);

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'governance');
  assert.deepEqual(
    manifest.constraints.map((c) => `${c.id}:${c.mode}`),
    ['repo/agents-md:enforce'],
  );
  assert.equal(manifest.files.find((f) => f.path === 'AGENTS.md')?.ownership, 'seeded');
  assert.equal((statSync(join(root, 'scripts/check-agents-md.mjs')).mode & 0o111) !== 0, true);

  const hook = readFileSync(join(root, '.githooks/pre-push'), 'utf8');
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(hook.includes('node scripts/check-agents-md.mjs\n'), true);
  assert.equal(hook.includes('node scripts/check-agents-md.mjs || true'), false);
  assert.equal(ci.includes('- run: node scripts/check-agents-md.mjs\n'), true);

  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
  const selftests = runSelftests(root);
  assert.equal(selftests.length, 1);
  assert.equal(selftests[0]?.passed, true);
  assert.equal(runCommand(root, ['node', 'scripts/check-agents-md.mjs']).exitCode, 0);

  const prettierConfig = {
    ...PRETTIER_PROJECT_OPTIONS,
    ...(await prettier.resolveConfig(join(root, '.prettierrc.json'))),
  };
  assert.equal(
    await prettier.check(readFileSync(join(root, 'AGENTS.md'), 'utf8'), {
      ...prettierConfig,
      parser: 'markdown',
    }),
    true,
  );
  assert.equal(
    await prettier.check(readFileSync(join(root, 'scripts/check-agents-md.mjs'), 'utf8'), {
      ...prettierConfig,
      parser: 'babel',
    }),
    true,
  );
});

test('check-agents-md script enforces line budget, non-empty sections, and existing files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { preset: 'governance', installHooks: false });
  const script = 'scripts/check-agents-md.mjs';
  const target = join(root, 'custom-agents.md');

  writeFileSync(
    target,
    `# Title\n\n## Commands\n\n- run\n\n## Conventions\n\n- rule\n\n${Array.from({ length: 145 }, (_, i) => `line ${i}`).join('\n')}\n`,
  );
  const tooLong = runCommand(root, ['node', script, 'custom-agents.md']);
  assert.equal(tooLong.exitCode, 1);
  assert.match(tooLong.stderr, /exceeds line budget of 150 lines/);
  assert.equal(
    runCommand(root, ['node', script, '--max-lines=200', 'custom-agents.md']).exitCode,
    0,
  );
  assert.equal(
    runCommand(root, ['node', script, '--max-lines', '200', 'custom-agents.md']).exitCode,
    0,
  );
  assert.equal(
    runCommand(root, ['node', script, '--max-lines', '0', 'custom-agents.md']).exitCode,
    1,
  );

  writeFileSync(target, '# Title\n\n## Commands\n\n<!-- todo -->\n\n## Conventions\n\n- rule\n');
  const emptySection = runCommand(root, ['node', script, 'custom-agents.md']);
  assert.equal(emptySection.exitCode, 1);
  assert.match(emptySection.stderr, /section has no content: ## Commands/);

  const missing = runCommand(root, ['node', script, 'missing-agents.md']);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stderr.includes('file does not exist'), true);
  assert.equal(missing.stderr.includes('missing required section'), false);
});

test('check-agents-md ignores headings and content inside HTML comments', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { preset: 'governance', installHooks: false });
  const script = 'scripts/check-agents-md.mjs';
  const target = join(root, 'commented-agents.md');

  const cases: Array<{ content: string; pattern: RegExp }> = [
    {
      content: '<!--\n## Commands\n-->\n## Conventions\n\n- ok\n',
      pattern: /missing required section: ## Commands/,
    },
    {
      content: '<!--\n## Commands\n-->\n<!--\n## Conventions\n-->\n',
      pattern: /AGENTS\.md is empty|missing required section/,
    },
    {
      content: '## Commands\n<!--\nstill comment\n## Conventions\n- ok\n',
      pattern: /section has no content: ## Commands[\s\S]*missing required section: ## Conventions/,
    },
  ];

  for (const entry of cases) {
    writeFileSync(target, entry.content);
    const result = runCommand(root, ['node', script, 'commented-agents.md']);
    assert.equal(result.exitCode, 1, `expected failure for: ${JSON.stringify(entry.content)}`);
    assert.match(result.stderr, entry.pattern);
  }

  writeFileSync(
    target,
    '<!-- intro\nstill comment -->\n# Title\n\n## Commands\n\n- pnpm test <!-- inline -->\n\n## Conventions\n\n- rule\n',
  );
  assert.equal(runCommand(root, ['node', script, 'commented-agents.md']).exitCode, 0);
});

test('addText reports when added constraints need no npm packages', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  const plan = planAdd(root, { constraints: ['repo/agents-md'], installHooks: false });
  assert.deepEqual(plan.requiredPackages, []);
  assert.match(addText(plan, null, null), /Added constraints require no additional npm packages\./);
});

test('selection validation supports governance preset and rejects preset conflicts', (t) => {
  const root = makeTypeScriptProject(t);

  assert.throws(
    () => buildProjectPlan(root, { preset: 'unknown-preset' }),
    (error: unknown) => hasErrorCode(error, 'unsupported-preset'),
  );
  assert.throws(
    () => buildProjectPlan(root, { preset: 'governance', constraints: ['repo/agents-md'] }),
    (error: unknown) => hasErrorCode(error, 'preset-selection-conflict'),
  );
  assert.throws(
    () => buildProjectPlan(root, { preset: 'minimal', exclude: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'preset-selection-conflict'),
  );

  const excludePlan = buildProjectPlan(root, { exclude: ['ts/lint'] });
  assert.equal(excludePlan.projectPlan.preset, 'custom');
  assert.equal(
    excludePlan.projectPlan.constraints.some((c) => c.id === 'repo/agents-md'),
    false,
  );
  assert.equal(excludePlan.projectPlan.constraints.length, 5);

  const mixed = buildProjectPlan(root, { constraints: ['repo/agents-md', 'ts/lint'] });
  assert.equal(mixed.projectPlan.preset, 'custom');
  assert.deepEqual(
    mixed.projectPlan.constraints.map((c) => c.id),
    ['ts/lint', 'repo/agents-md'],
  );
  assert.deepEqual(mixed.projectPlan.requiredPackages, ['oxlint']);
  assert.equal(
    mixed.projectPlan.files.some((f) => f.path === 'tsconfig.json'),
    false,
  );

  initializeProject(root, {
    preset: 'governance',
    report: ['repo/agents-md'],
    installHooks: false,
  });
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(
    auditProject(root).findings.some(
      (f) => f.code === 'report-mode' && f.constraintId === 'repo/agents-md',
    ),
    true,
  );
});

test('existing AGENTS.md is skipped as seeded and checked for governance sections', (t) => {
  const root = makeTypeScriptProject(t);
  const existing =
    '# Owner AGENTS\n\n## Commands\n\n- pnpm test\n\n## Conventions\n\n- be careful\n';
  writeFileSync(join(root, 'AGENTS.md'), existing);

  const init = initializeProject(root, { preset: 'governance', installHooks: false });
  assert.deepEqual(init.skipped, ['AGENTS.md']);
  assert.deepEqual(init.adopted, []);
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), existing);
  assert.equal(
    readManifest(root).files.some((f) => f.path === 'AGENTS.md'),
    false,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(runSelftests(root)[0]?.passed, true);

  writeFileSync(join(root, 'AGENTS.md'), '# Owner AGENTS\n\n## Commands\n\n- pnpm test\n');
  const check = runCommand(root, ['node', 'scripts/check-agents-md.mjs']);
  assert.equal(check.exitCode, 1);
  assert.match(check.stderr, /missing required section: ## Conventions/);
  assert.equal(auditProject(root).summary.errors, 0);
});

test('add and retire of repo/agents-md round-trip preset labels and preserve seeded AGENTS.md', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(
    planUpgrade(root).suggestions.some((s) => s.constraintId === 'repo/agents-md'),
    true,
  );

  applyAdd(planAdd(root, { constraints: ['repo/agents-md'], installHooks: false }));
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(existsSync(join(root, 'scripts/check-agents-md.mjs')), true);
  assert.equal(auditProject(root).summary.errors, 0);

  const governanceOnly = makeTypeScriptProject(t);
  initializeProject(governanceOnly, { preset: 'governance', installHooks: false });
  const govUpgrade = planUpgrade(governanceOnly);
  assert.equal(
    govUpgrade.suggestions.some((s) => s.constraintId === 'repo/agents-md'),
    false,
  );
  assert.equal(
    govUpgrade.notices.some((n) => n.kind === 'constraint-removed'),
    false,
  );

  const retire = planRetire(root, { constraints: ['repo/agents-md'] });
  assert.equal(
    retire.left.some((entry) => entry.path === 'AGENTS.md'),
    true,
  );
  applyRetire(retire);
  assert.equal(existsSync(join(root, 'AGENTS.md')), true);
  assert.equal(existsSync(join(root, 'scripts/check-agents-md.mjs')), false);
  assert.equal(existsSync(join(root, '.harness/fixtures/agents-md/good.md')), false);
  assert.equal(existsSync(join(root, '.githooks/pre-push')), true);
  assert.equal(
    readFileSync(join(root, '.githooks/pre-push'), 'utf8').includes('check-agents-md.mjs'),
    false,
  );
  assert.equal(readManifest(root).preset, 'minimal');
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});
