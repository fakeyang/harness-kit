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
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { runCommand } from '../src/core/commands.ts';
import { readManifest } from '../src/core/manifest.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const PRETTIER_PROJECT_OPTIONS = {
  semi: true,
  singleQuote: true,
  trailingComma: 'all' as const,
  printWidth: 100,
};

test('minimal defaults to seven including repo/agents-md while governance keeps its four items', async (t) => {
  const defaultRoot = makeTypeScriptProject(t);
  const defaultPlan = buildProjectPlan(defaultRoot);
  assert.equal(defaultPlan.projectPlan.preset, 'minimal');
  assert.equal(defaultPlan.projectPlan.constraints.length, 7);
  assert.equal(
    defaultPlan.projectPlan.constraints.some((c) => c.id === 'repo/agents-md'),
    true,
  );
  assert.deepEqual(
    defaultPlan.projectPlan.requiredPackages,
    buildProjectPlan(defaultRoot, { exclude: ['repo/agents-md'] }).projectPlan.requiredPackages,
  );
  assert.equal(defaultPlan.projectPlan.installCommand === null, false);
  initializeProject(defaultRoot, { installHooks: false });
  assert.equal(existsSync(join(defaultRoot, 'AGENTS.md')), true);
  assert.equal(existsSync(join(defaultRoot, 'scripts/check-agents-md.mjs')), true);
  assert.equal(
    (statSync(join(defaultRoot, 'scripts/check-agents-md.mjs')).mode & 0o111) !== 0,
    true,
  );
  assert.equal(existsSync(join(defaultRoot, '.harness/fixtures/agents-md/good.md')), true);
  assert.equal(existsSync(join(defaultRoot, '.harness/fixtures/agents-md/bad.md')), true);
  const defaultManifest = readManifest(defaultRoot);
  assert.equal(defaultManifest.preset, 'minimal');
  assert.equal(defaultManifest.files.find((f) => f.path === 'AGENTS.md')?.ownership, 'seeded');
  const defaultHook = readFileSync(join(defaultRoot, '.githooks/pre-push'), 'utf8');
  const defaultCi = readFileSync(join(defaultRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(defaultHook.includes('node scripts/check-agents-md.mjs\n'), true);
  assert.equal(defaultHook.includes('node scripts/check-agents-md.mjs || true'), false);
  assert.equal(defaultCi.includes('- run: node scripts/check-agents-md.mjs\n'), true);
  assert.deepEqual(auditProject(defaultRoot).summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(runSelftests(defaultRoot, ['repo/agents-md'])[0]?.passed, true);
  assert.equal(runCommand(defaultRoot, ['node', 'scripts/check-agents-md.mjs']).exitCode, 0);

  const root = makeTypeScriptProject(t);
  const plan = buildProjectPlan(root, { preset: 'governance' });
  assert.equal(plan.projectPlan.preset, 'governance');
  assert.deepEqual(
    plan.projectPlan.constraints.map((c) => c.id),
    ['repo/agents-md', 'repo/pr-template', 'repo/issue-templates', 'repo/dependabot'],
  );
  assert.deepEqual(plan.projectPlan.requiredPackages, []);
  assert.equal(plan.projectPlan.installCommand, null);
  const plannedPaths = plan.projectPlan.files.map((file) => file.path);
  assert.equal(plannedPaths.includes('AGENTS.md'), true);
  assert.equal(plannedPaths.includes('.githooks/pre-push'), true);
  assert.equal(plannedPaths.includes('.githooks/pre-commit'), false);
  assert.equal(plannedPaths.includes('.github/pull_request_template.md'), true);
  assert.equal(plannedPaths.includes('.github/ISSUE_TEMPLATE/bug.md'), true);
  assert.equal(plannedPaths.includes('.github/ISSUE_TEMPLATE/feature.md'), true);
  assert.equal(plannedPaths.includes('.github/ISSUE_TEMPLATE/config.yml'), true);
  assert.equal(plannedPaths.includes('.github/dependabot.yml'), true);
  assert.equal(plannedPaths.includes('.github/PULL_REQUEST_TEMPLATE/ai-declaration.md'), false);
  assert.equal(plannedPaths.includes('.github/AGENTS.md'), false);

  const result = initializeProject(root, { preset: 'governance', installHooks: false });
  assert.equal(result.installCommand, null);
  assert.deepEqual(result.requiredPackages, []);
  assert.deepEqual(result.skipped, []);

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'governance');
  assert.deepEqual(
    manifest.constraints.map((c) => `${c.id}:${c.mode}`),
    [
      'repo/agents-md:enforce',
      'repo/pr-template:enforce',
      'repo/issue-templates:enforce',
      'repo/dependabot:enforce',
    ],
  );
  assert.equal(manifest.files.find((f) => f.path === 'AGENTS.md')?.ownership, 'seeded');
  assert.equal((statSync(join(root, 'scripts/check-agents-md.mjs')).mode & 0o111) !== 0, true);

  const hook = readFileSync(join(root, '.githooks/pre-push'), 'utf8');
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(hook.includes('node scripts/check-agents-md.mjs\n'), true);
  assert.equal(hook.includes('node scripts/check-agents-md.mjs || true'), false);
  assert.equal(ci.includes('- run: node scripts/check-agents-md.mjs\n'), true);

  const govAudit = auditProject(root);
  assert.deepEqual(govAudit.summary, { errors: 0, warnings: 0, info: 3 });
  assert.equal(govAudit.findings.filter((f) => f.code === 'selftest-file').length, 3);
  const selftests = runSelftests(root);
  assert.equal(selftests.length, 4);
  assert.equal(
    selftests.every((r) => r.passed),
    true,
  );
  assert.equal(runCommand(root, ['node', 'scripts/check-agents-md.mjs']).exitCode, 0);
  const agentsText = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.equal(agentsText.includes('- ``'), false);
  // Text assertions only verify instructions exist in the template, never that roles behave independently.
  assert.equal(agentsText.includes('## Delivery principles\n'), true);
  assert.equal(agentsText.includes('## Product delivery workflow'), false);
  assert.equal(agentsText.includes('## Review workflow'), false);
  for (const phrase of [
    'development tasks that change code, tests, templates, or generated behavior',
    'separate Planner, Generator, and Evaluator agents or independent execution contexts',
    'when it supports them',
    'Planner may be the main coordinating agent but does not implement the change',
    'verifiable acceptance criteria',
    'adds appropriate regression tests',
    'runs relevant project checks, and reports actual results',
    'Generator self-checks are not independent acceptance',
    'fresh, independent, read-only agent',
    'did not plan or implement the change',
    'reviews the actual diff',
    'verifies acceptance criteria with execution evidence',
    'remain unverified and must not be reported as passed',
    'Never simulate role separation',
    'If separate agents are unavailable, run applicable project checks',
    'independent evaluation was not performed',
    'Agent creation, communication, and tools belong to the host AI tool',
    'unrelaxed acceptance contract',
    "owner's explicit approval",
    'a green CI run alone is not approval to relax a gate',
    'do not create agents or prove agent independence',
  ]) {
    assert.equal(agentsText.includes(phrase), true, `expected principle text: ${phrase}`);
  }
  for (const protocolDetail of [
    'productDepth',
    'functionality',
    'visualDesign',
    'codeQuality',
    'commit SHA',
    '2 rounds',
    'thresholds',
  ]) {
    assert.equal(
      agentsText.includes(protocolDetail),
      false,
      `protocol detail must be omitted: ${protocolDetail}`,
    );
  }
  assert.ok(agentsText.split('\n').length <= 150);

  const prettierConfig = {
    ...PRETTIER_PROJECT_OPTIONS,
    ...(await prettier.resolveConfig(join(root, '.prettierrc.json'))),
  };
  for (const [file, parser] of [
    ['AGENTS.md', 'markdown'],
    ['scripts/check-agents-md.mjs', 'babel'],
    ['.github/pull_request_template.md', 'markdown'],
    ['.github/ISSUE_TEMPLATE/bug.md', 'markdown'],
    ['.github/ISSUE_TEMPLATE/feature.md', 'markdown'],
    ['.github/ISSUE_TEMPLATE/config.yml', 'yaml'],
    ['.github/dependabot.yml', 'yaml'],
  ] as const) {
    assert.equal(
      await prettier.check(readFileSync(join(root, file), 'utf8'), {
        ...prettierConfig,
        parser,
      }),
      true,
      `expected Prettier-clean template: ${file}`,
    );
  }
});

test('tracked seeded AGENTS.md at template version 1 has no upgrade warning or file change', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['repo/agents-md'], installHooks: false });
  assert.equal(readManifest(root).files.find((f) => f.path === 'AGENTS.md')?.templateVersion, 1);

  const audit = auditProject(root);
  assert.equal(
    audit.findings.some((f) => f.code === 'template-update-available'),
    false,
  );
  const upgrade = planUpgrade(root);
  assert.equal(
    upgrade.changes.some(
      (change) => change.path === 'AGENTS.md' || change.path === 'AGENTS.md.new',
    ),
    false,
  );
});

test('governance file templates satisfy roadmap rules and optional constraints stay out of preset', async (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { preset: 'governance', installHooks: false });

  const prTemplate = readFileSync(join(root, '.github/pull_request_template.md'), 'utf8');
  for (const heading of ['## Motivation', '## Changes', '## Testing']) {
    assert.equal(prTemplate.includes(heading), true, heading);
  }
  assert.match(prTemplate, /Not verified/i);

  for (const name of ['bug.md', 'feature.md']) {
    const content = readFileSync(join(root, `.github/ISSUE_TEMPLATE/${name}`), 'utf8');
    assert.equal(/^type:/m.test(content), false, `${name} must not hardcode GitHub Issue Types`);
    assert.match(content, /^name: .+$/m);
    assert.match(content, /^about: .+$/m);
    assert.equal(
      await prettier.check(content, { ...PRETTIER_PROJECT_OPTIONS, parser: 'markdown' }),
      true,
      `${name} must pass project Prettier options`,
    );
    assert.equal(
      await prettier.check(content, { parser: 'markdown' }),
      true,
      `${name} must pass default Prettier options`,
    );
  }
  assert.match(
    readFileSync(join(root, '.github/ISSUE_TEMPLATE/config.yml'), 'utf8'),
    /blank_issues_enabled:/,
  );

  const dependabot = readFileSync(join(root, '.github/dependabot.yml'), 'utf8');
  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /package-ecosystem: npm/);
  assert.equal((dependabot.match(/interval: weekly/g) ?? []).length, 2);
  assert.equal((dependabot.match(/default-days: 7/g) ?? []).length, 2);
  assert.equal(dependabot.includes('labels:'), false);

  const minimalRoot = makeTypeScriptProject(t);
  initializeProject(minimalRoot, { installHooks: false });
  assert.equal(planAdd(minimalRoot, { constraints: ['repo/pr-ai-declaration'] }).added.length, 1);
  applyAdd(
    planAdd(minimalRoot, {
      constraints: ['repo/pr-ai-declaration', 'repo/github-agents-md'],
      installHooks: false,
    }),
  );
  assert.equal(readManifest(minimalRoot).preset, 'custom');
  assert.equal(existsSync(join(minimalRoot, '.github/AGENTS.md')), true);
  assert.equal(
    existsSync(join(minimalRoot, '.github/PULL_REQUEST_TEMPLATE/ai-declaration.md')),
    true,
  );
  assert.equal(
    runSelftests(minimalRoot, ['repo/pr-ai-declaration', 'repo/github-agents-md']).every(
      (r) => r.passed,
    ),
    true,
  );
  assert.equal(auditProject(minimalRoot).summary.errors, 0);
  assert.equal(auditProject(minimalRoot).summary.warnings, 0);

  for (const file of ['.github/PULL_REQUEST_TEMPLATE/ai-declaration.md', '.github/AGENTS.md']) {
    assert.equal(
      await prettier.check(readFileSync(join(minimalRoot, file), 'utf8'), {
        ...PRETTIER_PROJECT_OPTIONS,
        parser: 'markdown',
      }),
      true,
      `expected Prettier-clean optional template: ${file}`,
    );
  }

  const retire = applyRetire(
    planRetire(minimalRoot, { constraints: ['repo/pr-ai-declaration', 'repo/github-agents-md'] }),
  );
  assert.equal(retire.left.length, 2);
  assert.equal(existsSync(join(minimalRoot, '.github/AGENTS.md')), true);
  assert.equal(
    existsSync(join(minimalRoot, '.github/PULL_REQUEST_TEMPLATE/ai-declaration.md')),
    true,
  );
  assert.equal(readManifest(minimalRoot).preset, 'minimal');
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
  initializeProject(root, { exclude: ['repo/agents-md'], installHooks: false });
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
  assert.equal(excludePlan.projectPlan.constraints.length, 6);

  const excludeAgents = buildProjectPlan(root, { exclude: ['repo/agents-md'] });
  assert.equal(excludeAgents.projectPlan.preset, 'custom');
  assert.equal(excludeAgents.projectPlan.constraints.length, 6);
  assert.equal(
    excludeAgents.projectPlan.constraints.some((c) => c.id === 'repo/agents-md'),
    false,
  );
  for (const path of [
    'AGENTS.md',
    'scripts/check-agents-md.mjs',
    '.harness/fixtures/agents-md/good.md',
  ]) {
    assert.equal(
      excludeAgents.projectPlan.files.some((f) => f.path === path),
      false,
      `unexpected planned file: ${path}`,
    );
  }

  const excludeRoot = makeTypeScriptProject(t);
  initializeProject(excludeRoot, { exclude: ['repo/agents-md'], installHooks: false });
  assert.equal(readManifest(excludeRoot).preset, 'custom');
  assert.equal(existsSync(join(excludeRoot, 'AGENTS.md')), false);
  assert.equal(existsSync(join(excludeRoot, 'scripts/check-agents-md.mjs')), false);
  assert.equal(existsSync(join(excludeRoot, '.harness/fixtures/agents-md')), false);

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

  const init = initializeProject(root, { installHooks: false });
  assert.deepEqual(init.skipped, ['AGENTS.md']);
  assert.deepEqual(init.adopted, []);
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), existing);
  assert.equal(
    readManifest(root).files.some((f) => f.path === 'AGENTS.md'),
    false,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(runSelftests(root, ['repo/agents-md'])[0]?.passed, true);

  writeFileSync(join(root, 'AGENTS.md'), '# Owner AGENTS\n\n## Commands\n\n- pnpm test\n');
  const check = runCommand(root, ['node', 'scripts/check-agents-md.mjs']);
  assert.equal(check.exitCode, 1);
  assert.match(check.stderr, /missing required section: ## Conventions/);
  assert.equal(auditProject(root).summary.errors, 0);
});

test('retire and add of repo/agents-md round-trip default minimal through custom back to minimal', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(readManifest(root).constraints.length, 7);
  assert.equal(
    planUpgrade(root).suggestions.some((s) => s.constraintId === 'repo/agents-md'),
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
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(readManifest(root).constraints.length, 6);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const readd = planAdd(root, { constraints: ['repo/agents-md'], installHooks: false });
  assert.deepEqual(readd.skipped, ['AGENTS.md']);
  assert.deepEqual(readd.requiredPackages, []);
  applyAdd(readd);
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(readManifest(root).constraints.length, 7);
  assert.equal(existsSync(join(root, 'scripts/check-agents-md.mjs')), true);
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(auditProject(root).summary.warnings, 0);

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
});

test('legacy six-constraint minimal manifest is relabelled custom on upgrade without auto-adding constraints', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { exclude: ['repo/agents-md'], installHooks: false });
  const legacy = readManifest(root);
  assert.equal(legacy.constraints.length, 6);
  legacy.preset = 'minimal';
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(legacy, null, 2)}\n`);

  const dryUpgrade = planUpgrade(root);
  assert.equal(dryUpgrade.manifest?.preset, 'custom');
  assert.equal(dryUpgrade.manifest?.constraints.length, 6);
  assert.equal(
    dryUpgrade.changes.some((change) => change.path === 'AGENTS.md'),
    false,
  );
  assert.equal(
    dryUpgrade.suggestions.some((s) => s.constraintId === 'repo/agents-md'),
    true,
  );
  assert.equal(readManifest(root).preset, 'minimal');

  const applied = applyUpgrade(dryUpgrade);
  assert.equal(applied.audit.summary.errors, 0);
  assert.equal(applied.audit.summary.warnings, 0);
  const after = readManifest(root);
  assert.equal(after.preset, 'custom');
  assert.equal(after.constraints.length, 6);
  assert.equal(
    after.constraints.some((c) => c.id === 'repo/agents-md'),
    false,
  );
  assert.equal(existsSync(join(root, 'scripts/check-agents-md.mjs')), false);
  assert.equal(existsSync(join(root, '.githooks/pre-push')), true);
});
