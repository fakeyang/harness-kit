import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { manifestConstraint } from '../src/app/adapters.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import type {
  ConstraintDefinition,
  FileSpec,
  ProjectManifest,
  SelftestSpec,
  TemplateDefinition,
} from '../src/core/types.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const FILE_ONLY_ID = 'repo/test-file-only';
const FILE_ONLY_PATH = '.github/pull_request_template.md';
const FILE_ONLY_TEMPLATE_ID = 'repo/test-file-only-tpl';
const FILE_ONLY_BODY = '## Motivation\n\n## Changes\n\n## Testing\n';

const FILE_ONLY_TEMPLATE: TemplateDefinition = {
  id: FILE_ONLY_TEMPLATE_ID,
  version: 1,
  description: 'Pull request template test fixture',
  render: () => FILE_ONLY_BODY,
};

const FILE_ONLY_FILES: FileSpec[] = [
  { path: FILE_ONLY_PATH, templateId: FILE_ONLY_TEMPLATE_ID, ownership: 'seeded' },
];

const FILE_ONLY_DEF: ConstraintDefinition = {
  id: FILE_ONLY_ID,
  title: 'Pull request template (file-only test constraint)',
  description: 'Seed a PR template without wiring hook or CI stages.',
  category: 'docs',
  stages: [],
  mode: 'enforce',
  checkCommand: [],
  remediation: 'Restore or fill in the pull request template.',
  selftest: { mode: 'file', files: [FILE_ONLY_PATH] },
  files: [FILE_ONLY_PATH],
  packages: [],
};

function withFileOnlyAdapter(t: TestContext): void {
  const adapter = typescriptAdapter;
  const origCatalog = adapter.catalogConstraints.bind(adapter);
  const origBuildPlan = adapter.buildPlan.bind(adapter);
  const origTemplate = adapter.template.bind(adapter);

  adapter.catalogConstraints = (facts) => [...origCatalog(facts), FILE_ONLY_DEF];
  adapter.buildPlan = (facts, selection) => {
    if (selection?.constraints === undefined) return origBuildPlan(facts, selection);
    const hasSynthetic = selection.constraints.includes(FILE_ONLY_ID);
    const realIds = selection.constraints.filter((id) => id !== FILE_ONLY_ID);
    const base =
      realIds.length > 0
        ? origBuildPlan(facts, { ...selection, constraints: realIds })
        : { constraints: [], files: [], requiredPackages: [], preset: 'custom' };
    if (!hasSynthetic) return base;

    const constraint =
      selection.report?.includes(FILE_ONLY_ID) === true
        ? { ...FILE_ONLY_DEF, mode: 'report' as const }
        : FILE_ONLY_DEF;
    const constraints = [...base.constraints, constraint];
    return {
      constraints,
      files: [...base.files, ...FILE_ONLY_FILES.map((file) => ({ ...file }))],
      requiredPackages: base.requiredPackages,
      preset: 'custom',
    };
  };
  adapter.template = (id) => (id === FILE_ONLY_TEMPLATE_ID ? FILE_ONLY_TEMPLATE : origTemplate(id));

  t.after(() => {
    adapter.catalogConstraints = origCatalog;
    adapter.buildPlan = origBuildPlan;
    adapter.template = origTemplate;
  });
}

function baseManifest(constraint: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    generator: { name: 'harness-kit', version: '0.1.0' },
    project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'pnpm' },
    preset: 'custom',
    constraints: [
      {
        id: 'repo/file-doc',
        title: 'File doc',
        category: 'docs',
        stages: [],
        mode: 'enforce',
        checkCommand: [],
        remediation: 'Create the file.',
        selftest: { mode: 'file', files: ['docs/guide.md', 'config/settings.json'] },
        ...constraint,
      },
    ],
    files: [],
  };
}

function manifestWithConstraint(constraint: Record<string, unknown>): ProjectManifest {
  return validateManifest(baseManifest(constraint));
}

function writeManifest(root: string, value: unknown): void {
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(join(root, '.harness/manifest.json'), `${JSON.stringify(value, null, 2)}\n`);
}

test('validateManifest accepts file-only selftests and enforces stage/command/files invariants', () => {
  const valid = manifestWithConstraint({});
  assert.equal(valid.schemaVersion, 1);
  assert.deepEqual(valid.constraints[0]?.checkCommand, []);
  assert.deepEqual(valid.constraints[0]?.selftest.files, ['docs/guide.md', 'config/settings.json']);

  const invalidConstraints: Array<Record<string, unknown>> = [
    { stages: ['ci'] },
    { checkCommand: ['node', 'check.mjs'] },
    { selftest: { mode: 'file' } },
    { selftest: { mode: 'file', files: [] } },
    { selftest: { mode: 'file', files: ['../outside.md'] } },
    { selftest: { mode: 'file', files: ['/abs.md'] } },
    { selftest: { mode: 'file', files: [' padded.md'] } },
    { selftest: { mode: 'file', files: ['docs\\..\\escape.md'] } },
    { selftest: { mode: 'bogus', files: ['docs/guide.md'] } },
  ];
  for (const patch of invalidConstraints) {
    assert.throws(
      () => manifestWithConstraint(patch),
      (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
      `expected rejection for ${JSON.stringify(patch)}`,
    );
  }

  const nonFileModes: SelftestSpec[] = [{ mode: 'smoke' }, { mode: 'fixture' }];
  for (const selftest of nonFileModes) {
    assert.throws(
      () => manifestWithConstraint({ stages: [], checkCommand: [], selftest }),
      (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
    );
  }
});

test('validateManifest allows optional empty files for non-file selftests and rejects escaping entries', () => {
  for (const mode of ['smoke', 'fixture'] as const) {
    const withEmptyFiles = manifestWithConstraint({
      selftest: { mode, files: [] },
      checkCommand: ['node', 'check.mjs'],
    });
    assert.deepEqual(withEmptyFiles.constraints[0]?.selftest.files, []);

    assert.throws(
      () =>
        manifestWithConstraint({
          selftest: { mode, files: ['../x'] },
          checkCommand: ['node', 'check.mjs'],
        }),
      (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
    );
  }

  assert.throws(
    () => manifestWithConstraint({ selftest: { mode: 'file', files: [] } }),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('validateManifest rejects pendingMode on constraints without stages', () => {
  assert.throws(
    () =>
      validateManifest(
        baseManifest({
          selftest: { mode: 'file', files: ['docs/guide.md'] },
          stages: [],
          checkCommand: [],
          pendingMode: 'report',
        }),
      ),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  assert.throws(
    () =>
      validateManifest({
        ...baseManifest({}),
        constraints: [
          {
            id: 'repo/stage-less',
            title: 'Stage-less',
            category: 'docs',
            stages: [],
            mode: 'enforce',
            checkCommand: ['node', 'check.mjs'],
            remediation: 'Fix it.',
            selftest: { mode: 'smoke' },
            pendingMode: 'enforce',
          },
        ],
      }),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const valid = manifestWithConstraint({
    stages: ['ci'],
    checkCommand: ['node', 'check.mjs'],
    selftest: { mode: 'smoke' },
    pendingMode: 'report',
  });
  assert.equal(valid.constraints[0]?.pendingMode, 'report');
});

test('manifestConstraint deep-copies file selftest files', () => {
  const def: ConstraintDefinition = {
    ...FILE_ONLY_DEF,
    selftest: { mode: 'file', files: [FILE_ONLY_PATH] },
  };
  const converted = manifestConstraint(def);
  def.selftest.files?.push('other.md');
  assert.deepEqual(converted.selftest.files, [FILE_ONLY_PATH]);
});

test('file selftest checks non-empty text and JSON and fails missing/blank/dir/escape paths', (t) => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'docs/guide.md'), '# Guide\n');
  writeFileSync(join(root, 'config/settings.json'), '{"ok":true}\n');
  writeManifest(root, manifestWithConstraint({}));

  const pass = runSelftests(root);
  assert.equal(pass[0]?.mode, 'file');
  assert.equal(pass[0]?.passed, true);
  assert.equal(pass[0]?.checks.length, 2);

  writeFileSync(join(root, 'config/settings.json'), '{ broken');
  const badJson = runSelftests(root)[0];
  assert.equal(badJson?.passed, false);
  assert.match(badJson?.checks[1]?.output ?? '', /Invalid JSON/);

  writeFileSync(join(root, 'config/settings.json'), '{"ok":1}\n');
  writeFileSync(join(root, 'docs/guide.md'), '   \n\n');
  assert.equal(runSelftests(root)[0]?.passed, false);

  rmSync(join(root, 'docs/guide.md'));
  assert.equal(runSelftests(root)[0]?.passed, false);

  mkdirSync(join(root, 'docs/guide.md'));
  assert.equal(runSelftests(root)[0]?.passed, false);
  rmSync(join(root, 'docs/guide.md'), { recursive: true });

  try {
    symlinkSync('/etc/passwd', join(root, 'docs/guide.md'), 'file');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return;
    throw error;
  }
  const escaped = runSelftests(root)[0];
  assert.equal(escaped?.passed, false);
  assert.equal(escaped?.checks[0]?.passed, false);
});

test('smoke selftest still runs checkCommand and audit keeps smoke info', (t) => {
  const root = makeTypeScriptProject(t);
  const manifest = manifestWithConstraint({
    stages: ['pre-commit'],
    checkCommand: ['node', '-e', 'process.exit(7)'],
    selftest: { mode: 'smoke' },
  });
  writeManifest(root, manifest);

  const results = runSelftests(root);
  assert.equal(results[0]?.mode, 'smoke');
  assert.equal(results[0]?.passed, false);
  assert.equal(results[0]?.checks[0]?.exitCode, 7);

  const report = auditProject(root);
  assert.equal(
    report.findings.some((f) => f.code === 'selftest-smoke'),
    true,
  );
});

test('audit reports selftest-file info without report-mode or wiring findings for stage-less constraints', (t) => {
  const root = makeTypeScriptProject(t);
  writeManifest(root, baseManifest({ mode: 'report' }));

  const report = auditProject(root);
  assert.equal(report.summary.errors, 0, JSON.stringify(report.findings));
  assert.equal(report.summary.warnings, 0, JSON.stringify(report.findings));
  const fileInfos = report.findings.filter((f) => f.code === 'selftest-file');
  assert.equal(fileInfos.length, 1);
  assert.equal(fileInfos[0]?.severity, 'info');
  assert.equal(fileInfos[0]?.constraintId, 'repo/file-doc');
});

test('plan/init/add/upgrade/retire handle a catalog pure-file constraint end to end', (t) => {
  withFileOnlyAdapter(t);

  const soloRoot = makeTypeScriptProject(t);
  const soloPlan = buildProjectPlan(soloRoot, { constraints: [FILE_ONLY_ID] });
  assert.deepEqual(
    soloPlan.projectPlan.files.map((file) => file.path),
    [FILE_ONLY_PATH],
  );
  assert.equal(soloPlan.projectPlan.installCommand, null);
  assert.equal(soloPlan.projectPlan.preset, 'custom');

  const soloInit = initializeProject(soloRoot, { constraints: [FILE_ONLY_ID] });
  assert.equal(existsSync(join(soloRoot, '.githooks')), false);
  assert.equal(existsSync(join(soloRoot, '.github/workflows/ci.yml')), false);
  assert.equal(readManifest(soloRoot).hooks, undefined);
  assert.equal(soloInit.hooks.installed, false);
  assert.equal(readFileSync(join(soloRoot, FILE_ONLY_PATH), 'utf8'), FILE_ONLY_BODY);
  const soloAudit = auditProject(soloRoot);
  assert.equal(soloAudit.summary.errors, 0, JSON.stringify(soloAudit.findings));
  assert.equal(soloAudit.summary.warnings, 0, JSON.stringify(soloAudit.findings));
  assert.equal(soloAudit.summary.info, 1);
  assert.equal(runSelftests(soloRoot)[0]?.passed, true);

  const soloUpgrade = planUpgrade(soloRoot);
  assert.equal(
    soloUpgrade.suggestions.some((s) => s.constraintId === FILE_ONLY_ID),
    false,
  );
  assert.equal(soloUpgrade.notices.length, 0);
  assert.equal(soloUpgrade.changes.length, 0);
  assert.equal(soloUpgrade.manifest, undefined);

  applyUpgrade(planUpgrade(soloRoot, { report: [FILE_ONLY_ID] }));
  assert.equal(readManifest(soloRoot).constraints[0]?.mode, 'report');
  assert.equal(
    auditProject(soloRoot).findings.some((f) => f.code === 'report-mode'),
    false,
  );
  applyUpgrade(planUpgrade(soloRoot, { enforce: [FILE_ONLY_ID] }));
  assert.equal(readManifest(soloRoot).constraints[0]?.mode, 'enforce');

  const retireSolo = applyRetire(planRetire(soloRoot, { constraints: [FILE_ONLY_ID] }));
  assert.equal(existsSync(join(soloRoot, FILE_ONLY_PATH)), true);
  assert.equal(
    retireSolo.left.some((item) => item.path === FILE_ONLY_PATH),
    true,
  );
  assert.equal(readManifest(soloRoot).constraints.length, 0);
  assert.equal(readManifest(soloRoot).files.length, 0);

  const mainRoot = makeTypeScriptProject(t);
  initializeProject(mainRoot, { installHooks: false });
  const preCommitBefore = readFileSync(join(mainRoot, '.githooks/pre-commit'), 'utf8');
  const ciBefore = readFileSync(join(mainRoot, '.github/workflows/ci.yml'), 'utf8');

  const addPlan = planAdd(mainRoot, { constraints: [FILE_ONLY_ID] });
  assert.deepEqual(
    addPlan.changes.map((change) => change.path),
    [FILE_ONLY_PATH],
  );
  applyAdd(addPlan);
  assert.equal(readFileSync(join(mainRoot, '.githooks/pre-commit'), 'utf8'), preCommitBefore);
  assert.equal(readFileSync(join(mainRoot, '.github/workflows/ci.yml'), 'utf8'), ciBefore);
  assert.equal(auditProject(mainRoot).summary.errors, 0);
  assert.equal(auditProject(mainRoot).summary.warnings, 0);
  assert.equal(runSelftests(mainRoot, [FILE_ONLY_ID])[0]?.passed, true);

  applyRetire(planRetire(mainRoot, { constraints: [FILE_ONLY_ID] }));
  assert.equal(existsSync(join(mainRoot, FILE_ONLY_PATH)), true);
  assert.equal(
    readManifest(mainRoot).files.some((file) => file.path === FILE_ONLY_PATH),
    false,
  );
});

test('init/add skip existing seeded file for a pure-file constraint and file selftest checks it on disk', (t) => {
  withFileOnlyAdapter(t);
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.github'), { recursive: true });
  writeFileSync(join(root, FILE_ONLY_PATH), '   \n');

  const init = initializeProject(root, { constraints: [FILE_ONLY_ID], installHooks: false });
  assert.deepEqual(init.skipped, [FILE_ONLY_PATH]);
  assert.equal(
    readManifest(root).files.some((f) => f.path === FILE_ONLY_PATH),
    false,
  );
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(runSelftests(root)[0]?.passed, false);

  writeFileSync(join(root, FILE_ONLY_PATH), FILE_ONLY_BODY);
  assert.equal(runSelftests(root)[0]?.passed, true);

  const addRoot = makeTypeScriptProject(t);
  mkdirSync(join(addRoot, '.github'), { recursive: true });
  writeFileSync(join(addRoot, FILE_ONLY_PATH), FILE_ONLY_BODY);
  initializeProject(addRoot, { installHooks: false });
  const plan = planAdd(addRoot, { constraints: [FILE_ONLY_ID] });
  assert.deepEqual(plan.skipped, [FILE_ONLY_PATH]);
  assert.equal(plan.changes.length, 0);
  applyAdd(plan);
  assert.equal(runSelftests(addRoot, [FILE_ONLY_ID])[0]?.passed, true);
});

test('upgrade defers catalog selftest/command updates that conflict with manifest stages', (t) => {
  withFileOnlyAdapter(t);

  const commandRoot = makeTypeScriptProject(t);
  initializeProject(commandRoot, { constraints: ['ts/lint'], installHooks: false });
  const originalCommandConstraint = readManifest(commandRoot).constraints.find(
    (c) => c.id === 'ts/lint',
  );
  assert.ok(originalCommandConstraint);

  const fileRoot = makeTypeScriptProject(t);
  initializeProject(fileRoot, { constraints: [FILE_ONLY_ID], installHooks: false });
  const originalFileConstraint = readManifest(fileRoot).constraints.find(
    (c) => c.id === FILE_ONLY_ID,
  );
  assert.ok(originalFileConstraint);

  const adapter = typescriptAdapter;
  const previousCatalog = adapter.catalogConstraints;
  let scenario: 'command-to-file' | 'file-to-command' | 'file-to-empty-smoke' = 'command-to-file';
  adapter.catalogConstraints = (facts) =>
    previousCatalog(facts).map((constraint) => {
      if (constraint.id === 'ts/lint' && scenario === 'command-to-file') {
        return {
          ...constraint,
          checkCommand: [],
          selftest: { mode: 'file' as const, files: ['package.json'] },
        };
      }
      if (constraint.id === FILE_ONLY_ID && scenario === 'file-to-command') {
        return { ...constraint, checkCommand: ['node', 'check-file.mjs'] };
      }
      if (constraint.id === FILE_ONLY_ID && scenario === 'file-to-empty-smoke') {
        return { ...constraint, selftest: { mode: 'smoke' as const } };
      }
      return constraint;
    });
  t.after(() => {
    adapter.catalogConstraints = previousCatalog;
  });

  const commandPlan = planUpgrade(commandRoot, { report: ['ts/lint'] });
  assert.ok(commandPlan.manifest);
  assert.equal(
    commandPlan.notices.some(
      (n) => n.kind === 'constraint-update-deferred' && n.constraintId === 'ts/lint',
    ),
    true,
  );
  const commandResult = commandPlan.manifest.constraints.find((c) => c.id === 'ts/lint');
  assert.deepEqual(commandResult?.selftest, originalCommandConstraint.selftest);
  assert.deepEqual(commandResult?.checkCommand, originalCommandConstraint.checkCommand);
  applyUpgrade(commandPlan);
  const afterCommand = readManifest(commandRoot).constraints.find((c) => c.id === 'ts/lint');
  assert.deepEqual(afterCommand?.selftest, originalCommandConstraint.selftest);
  assert.deepEqual(afterCommand?.checkCommand, originalCommandConstraint.checkCommand);

  for (const nextScenario of ['file-to-command', 'file-to-empty-smoke'] as const) {
    scenario = nextScenario;
    const plan = planUpgrade(fileRoot, { report: [FILE_ONLY_ID] });
    assert.ok(plan.manifest);
    assert.equal(
      plan.notices.some(
        (n) => n.kind === 'constraint-update-deferred' && n.constraintId === FILE_ONLY_ID,
      ),
      true,
      nextScenario,
    );
    const deferred = plan.manifest.constraints.find((c) => c.id === FILE_ONLY_ID);
    assert.deepEqual(deferred?.selftest, originalFileConstraint.selftest, nextScenario);
    assert.deepEqual(deferred?.checkCommand, [], nextScenario);
    applyUpgrade(plan);
    const after = readManifest(fileRoot).constraints.find((c) => c.id === FILE_ONLY_ID);
    assert.deepEqual(after?.selftest, originalFileConstraint.selftest, nextScenario);
    assert.deepEqual(after?.checkCommand, [], nextScenario);
    applyUpgrade(planUpgrade(fileRoot, { enforce: [FILE_ONLY_ID] }));
  }
});
