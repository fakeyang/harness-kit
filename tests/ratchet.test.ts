import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { applyBaseline, planBaseline } from '../src/app/baseline.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { applyResolve, planResolve } from '../src/app/resolve.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { parseArgs } from '../src/cli/args.ts';
import { runCommand } from '../src/core/commands.ts';
import { readManifest, validateManifest } from '../src/core/manifest.ts';
import {
  baselineText,
  compareFingerprints,
  DEFAULT_RATCHET_BASELINE_PATH,
  expectedWiringText,
  parseViolations,
  RATCHET_WRAPPER_PATH,
  ratchetExtractorCommand,
  ratchetWrapperCommand,
} from '../src/core/ratchet.ts';
import { sha256 } from '../src/core/hash.ts';
import { PROJECT_ROOT, hasErrorCode, makeTypeScriptProject } from './helpers.ts';

function makeOfflineToolProject(t: TestContext): string {
  const root = makeTypeScriptProject(t);
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify(
      {
        name: 'temp-project',
        private: true,
        type: 'module',
        packageManager: 'npm@10.0.0',
        devDependencies: { oxlint: '^0.0.0', prettier: '^0.0.0' },
      },
      null,
      2,
    )}\n`,
  );
  mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
  for (const bin of ['oxlint', 'prettier']) {
    symlinkSync(
      join(PROJECT_ROOT, 'node_modules', '.bin', bin),
      join(root, 'node_modules', '.bin', bin),
    );
  }
  return root;
}

function writeProjectManifest(
  root: string,
  build: (manifest: ReturnType<typeof readManifest>) => unknown,
): void {
  const next = validateManifest(build(readManifest(root)));
  writeFileSync(join(root, '.harness/manifest.json'), `${JSON.stringify(next, null, 2)}\n`);
}

test('ratchet parsers extract stable multiset fingerprints and fail closed on tool crashes', () => {
  const root = '/tmp/project';
  const oxlintJson = JSON.stringify({
    diagnostics: [
      {
        message: '`debugger` statement is not allowed',
        code: 'eslint(no-debugger)',
        filename: `${root}/src/a.ts`,
        labels: [{ span: { line: 2, column: 1 } }],
      },
      {
        message: '`debugger` statement is not allowed',
        code: 'eslint(no-debugger)',
        filename: `${root}/src/a.ts`,
        labels: [{ span: { line: 9, column: 1 } }],
      },
    ],
  });
  const oxItems = parseViolations('oxlint', { exitCode: 1, stdout: oxlintJson, stderr: '' }, root);
  assert.equal(oxItems.length, 2);
  assert.equal(oxItems[0]?.hash, oxItems[1]?.hash);
  assert.notEqual(oxItems[0]?.label, oxItems[1]?.label);
  assert.throws(
    () =>
      parseViolations(
        'oxlint',
        { exitCode: 1, stdout: '{"diagnostics":[]}', stderr: 'internal panic' },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );
  assert.throws(
    () => parseViolations('oxlint', { exitCode: 1, stdout: 'not json', stderr: '' }, root),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );

  assert.deepEqual(parseViolations('prettier', { exitCode: 0, stdout: '', stderr: '' }, root), []);
  const prettierItems = parseViolations(
    'prettier',
    { exitCode: 1, stdout: 'src/a.ts\nsrc/b.ts\n', stderr: '' },
    root,
  );
  assert.equal(prettierItems.length, 2);
  assert.throws(
    () =>
      parseViolations(
        'prettier',
        { exitCode: 2, stdout: '', stderr: '[error] No files matching' },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );
  const bracketFiles = parseViolations(
    'prettier',
    { exitCode: 1, stdout: '[weird].ts\n[dir]/a.ts\n', stderr: '' },
    root,
  );
  assert.equal(bracketFiles.length, 2);

  const tscLine1 =
    "src/a.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const tscLine2 =
    "src/a.ts(99,8): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  const tscA = parseViolations('tsc', { exitCode: 2, stdout: tscLine1, stderr: '' }, root);
  const tscB = parseViolations('tsc', { exitCode: 2, stdout: tscLine2, stderr: '' }, root);
  assert.equal(tscA[0]?.hash, tscB[0]?.hash);
  assert.throws(
    () =>
      parseViolations(
        'tsc',
        { exitCode: 2, stdout: '', stderr: "error TS5023: Unknown compiler option 'foo'." },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );
  assert.throws(
    () =>
      parseViolations(
        'tsc',
        {
          exitCode: 2,
          stdout: `${tscLine1}error TS5083: Cannot read file './missing-base.json'.\n`,
          stderr: '',
        },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );

  for (const extractor of [
    'oxlint',
    'prettier',
    'tsc',
    'no-empty-catch',
    'architecture',
  ] as const) {
    assert.throws(
      () => parseViolations(extractor, { exitCode: null, stdout: '', stderr: '' }, root),
      (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
    );
  }

  const catchOut = {
    exitCode: 1,
    stdout: '',
    stderr:
      'src/a.ts:3:5: empty catch block. Handle the error or explain why it is safe to ignore.\n',
  };
  const catchItems = parseViolations('no-empty-catch', catchOut, root);
  assert.equal(catchItems.length, 1);
  assert.throws(
    () =>
      parseViolations(
        'no-empty-catch',
        { exitCode: 1, stdout: '', stderr: 'Cannot find module typescript' },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );

  const architectureLine =
    'src/core/a.ts:3:5: architecture rule "core-is-independent" forbids src/app/index.ts\n';
  const architectureItems = parseViolations(
    'architecture',
    { exitCode: 1, stdout: '', stderr: architectureLine },
    root,
  );
  assert.equal(architectureItems.length, 1);
  assert.equal(architectureItems[0]?.label.includes('src/core/a.ts:3:5'), true);
  const movedArchitectureItems = parseViolations(
    'architecture',
    {
      exitCode: 1,
      stdout: '',
      stderr: architectureLine.replace('src/core/a.ts:3:5', 'src/core/a.ts:30:8'),
    },
    root,
  );
  assert.equal(architectureItems[0]?.hash, movedArchitectureItems[0]?.hash);
  assert.throws(
    () =>
      parseViolations(
        'architecture',
        { exitCode: 1, stdout: '', stderr: 'architecture: Cannot read config' },
        root,
      ),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );

  const cmp = compareFingerprints(['A', 'C'], ['A', 'B', 'A']);
  assert.deepEqual(cmp.addedHashes, ['C']);
  assert.equal(cmp.removedCount, 2);
  assert.equal(cmp.passed, false);
  assert.equal(compareFingerprints(['A', 'A'], ['A']).passed, false);
  assert.deepEqual(compareFingerprints(['A'], ['A']), {
    addedHashes: [],
    removedCount: 0,
    passed: true,
  });
});

test('architecture ratchet hashes normalized imported targets without whitespace collisions and fails closed on bad lines', () => {
  const root = '/tmp/project';
  const line = (file: string, target: string, position = '3:5'): string =>
    `${file}:${position}: architecture rule "core-is-independent" forbids ${target}\n`;
  const escapeField = (value: string): string =>
    JSON.stringify(value)
      .slice(1, -1)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

  const movedA = parseViolations(
    'architecture',
    { exitCode: 1, stdout: '', stderr: line('src/core/a.ts', 'src/app/index.ts', '3:5') },
    root,
  );
  const movedB = parseViolations(
    'architecture',
    { exitCode: 1, stdout: '', stderr: line('src/core/a.ts', 'src/app/index.ts', '40:9') },
    root,
  );
  assert.equal(movedA[0]?.hash, movedB[0]?.hash);
  assert.notEqual(movedA[0]?.label, movedB[0]?.label);

  const targets = [
    'src/app/a b.ts',
    'src/app/a  b.ts',
    'src/app/a\tb.ts',
    'src/app/a\nb.ts',
    'src/app/a\\nb.ts',
    'src/app/a\rb.ts',
    'src/app/a\u2028b.ts',
  ];
  const specialItems = parseViolations(
    'architecture',
    {
      exitCode: 1,
      stdout: '',
      stderr: targets.map((target) => line('src/core/a.ts', escapeField(target))).join(''),
    },
    root,
  );
  assert.equal(specialItems.length, targets.length);
  assert.equal(new Set(specialItems.map((item) => item.hash)).size, targets.length);
  for (const item of specialItems) {
    assert.equal(/[\r\n\u2028\u2029]/.test(item.label), false);
  }

  const specialFiles = parseViolations(
    'architecture',
    {
      exitCode: 1,
      stdout: '',
      stderr:
        line(escapeField('src/core/a\nb.ts'), 'src/app/index.ts') +
        line(escapeField('src/core/a\\nb.ts'), 'src/app/index.ts'),
    },
    root,
  );
  assert.equal(specialFiles.length, 2);
  assert.notEqual(specialFiles[0]?.hash, specialFiles[1]?.hash);
  assert.equal(
    specialFiles.every((item) => !item.label.includes('\n')),
    true,
  );

  const backslashItems = parseViolations(
    'architecture',
    {
      exitCode: 1,
      stdout: '',
      stderr:
        line(escapeField('src/core/c\\d.ts'), 'src/app/one.ts') +
        line(escapeField('src/core/c/d.ts'), 'src/app/one.ts'),
    },
    root,
  );
  assert.equal(backslashItems.length, 2);
  assert.notEqual(backslashItems[0]?.hash, backslashItems[1]?.hash);
  assert.equal(backslashItems[0]?.label.startsWith('src/core/c\\d.ts:3:5:'), true);
  assert.equal(backslashItems[1]?.label.startsWith('src/core/c/d.ts:3:5:'), true);

  const validLine = line('src/core/a.ts', 'src/app/index.ts');
  for (const stderr of [
    'architecture: Cannot read config\n',
    `${validLine}src/core/b.ts:4:1: architecture rule "core-is-independent" forbids trailing\\\n`,
    `${validLine}src/core/b.ts:4:1: architecture rule "Bad Rule" forbids src/app/x.ts\n`,
    `${validLine}src/core/b.ts:4:1: architecture rule broken output\n`,
  ]) {
    assert.throws(
      () => parseViolations('architecture', { exitCode: 1, stdout: '', stderr }, root),
      (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
    );
  }
});

test('ratchetExtractorCommand and wrapper command helpers are deterministic', () => {
  assert.deepEqual(ratchetExtractorCommand(['pnpm', 'exec', 'oxlint', '.'], 'oxlint'), [
    'pnpm',
    'exec',
    'oxlint',
    '.',
    '--format',
    'json',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'prettier', '--check', '.'], 'prettier'), [
    'npx',
    'prettier',
    '--list-different',
    '.',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'tsc', '--noEmit'], 'tsc'), [
    'npx',
    'tsc',
    '--noEmit',
    '--pretty',
    'false',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['oxlint', '--format=json', '.'], 'oxlint'), [
    'oxlint',
    '--format=json',
    '.',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['oxlint', '--format', '--fix'], 'oxlint'), [
    'oxlint',
    '--format',
    'json',
    '--fix',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'tsc', '--pretty', '--noEmit'], 'tsc'), [
    'npx',
    'tsc',
    '--pretty',
    'false',
    '--noEmit',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'tsc', '--noEmit', '--pretty'], 'tsc'), [
    'npx',
    'tsc',
    '--noEmit',
    '--pretty',
    'false',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'tsc', '--pretty=false'], 'tsc'), [
    'npx',
    'tsc',
    '--pretty=false',
  ]);
  assert.deepEqual(ratchetExtractorCommand(['npx', 'prettier', '-c', '.'], 'prettier'), [
    'npx',
    'prettier',
    '--list-different',
    '.',
  ]);
  assert.deepEqual(
    ratchetExtractorCommand(['npx', 'prettier', '--list-different', '.'], 'prettier'),
    ['npx', 'prettier', '--list-different', '.'],
  );

  const constraint = {
    id: 'ts/lint',
    checkCommand: ['pnpm', 'exec', 'oxlint', '.'],
    ratchetExtractor: 'oxlint' as const,
  };
  assert.equal(
    expectedWiringText(constraint, 'ratchet'),
    'node scripts/harness-ratchet.mjs --id ts/lint --extractor oxlint --baseline .harness/ratchet-baseline.json -- pnpm exec oxlint .',
  );
  assert.equal(expectedWiringText(constraint, 'enforce'), 'pnpm exec oxlint .');
  assert.throws(
    () =>
      ratchetWrapperCommand({
        id: 'ts/test',
        checkCommand: ['pnpm', 'exec', 'vitest', 'run'],
        ratchetExtractor: undefined,
      }),
    (error: unknown) => hasErrorCode(error, 'ratchet-unsupported'),
  );
});

test('tsc parser merges continuation lines and detects continuation replacement as a new violation', () => {
  const root = '/tmp/project';
  const base =
    "src/a.ts(3,3): error TS2769: No overload matches this call.\n  The last overload gave the following error.\n    Argument of type 'boolean' is not assignable to parameter of type 'string'.\n";
  const shifted = base.replace('(3,3)', '(30,7)');
  const changedContinuation = base.replace("type 'boolean'", "type 'string'");

  const parsed = parseViolations('tsc', { exitCode: 2, stdout: base, stderr: '' }, root);
  assert.equal(parsed.length, 1);
  assert.equal(
    parsed[0]?.label,
    "src/a.ts:3:3: No overload matches this call. The last overload gave the following error. Argument of type 'boolean' is not assignable to parameter of type 'string'. [TS2769]",
  );
  const shiftedParsed = parseViolations('tsc', { exitCode: 2, stdout: shifted, stderr: '' }, root);
  assert.equal(shiftedParsed[0]?.hash, parsed[0]?.hash);
  assert.notEqual(shiftedParsed[0]?.label, parsed[0]?.label);

  const changedParsed = parseViolations(
    'tsc',
    { exitCode: 2, stdout: changedContinuation, stderr: '' },
    root,
  );
  assert.equal(changedParsed.length, 1);
  assert.notEqual(changedParsed[0]?.hash, parsed[0]?.hash);

  const comparison = compareFingerprints(
    changedParsed.map((item) => item.hash),
    parsed.map((item) => item.hash),
  );
  assert.equal(comparison.passed, false);
  assert.deepEqual(comparison.addedHashes, [changedParsed[0]?.hash]);
});

test('manifest and selection validation enforce ratchet invariants and supported constraints', (t) => {
  const root = makeTypeScriptProject(t);
  assert.throws(
    () => buildProjectPlan(root, { ratchet: ['ts/test'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
  assert.throws(
    () => buildProjectPlan(root, { ratchet: ['ts/coverage'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
  assert.throws(
    () => buildProjectPlan(root, { ratchet: ['ts/lint'], report: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
  assert.throws(
    () =>
      buildProjectPlan(root, {
        constraints: ['ts/format'],
        ratchet: ['ts/lint'],
      }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );

  assert.equal(parseArgs(['baseline', '--apply']).errors.length, 0);
  assert.equal(parseArgs(['baseline', '--exclude', 'ts/lint']).errors.length > 0, true);
  assert.equal(parseArgs(['selftest', '--ratchet', 'ts/lint']).errors.length > 0, true);
  assert.equal(
    parseArgs(['upgrade', '--enforce', 'ts/lint', '--ratchet', 'ts/lint']).errors.length > 0,
    true,
  );
  assert.equal(
    parseArgs(['plan', '--report', 'ts/lint', '--ratchet', 'ts/lint']).errors.length > 0,
    true,
  );

  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });
  const base = readManifest(root);

  const badExtractor = structuredClone(base);
  badExtractor.constraints[0]!.mode = 'ratchet';
  badExtractor.constraints[0]!.ratchetExtractor = undefined;
  assert.throws(
    () => validateManifest(JSON.parse(JSON.stringify(badExtractor))),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const noStage = structuredClone(base);
  noStage.constraints[0]!.mode = 'ratchet';
  noStage.constraints[0]!.ratchetExtractor = 'oxlint';
  noStage.constraints[0]!.stages = [];
  assert.throws(
    () => validateManifest(noStage),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const badBaselinePath = structuredClone(base);
  (badBaselinePath as unknown as Record<string, unknown>).baseline = {
    path: '.harness/manifest.json',
    sha256: 'abc',
  };
  assert.throws(
    () => validateManifest(badBaselinePath),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('init --ratchet offline lifecycle: fail-closed before baseline, capture, block new, shrink-only, reject tamper', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\ndebugger;\n');

  const init = initializeProject(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });
  assert.equal(
    init.warnings.some((w) => w.includes('baseline --apply')),
    true,
  );

  const manifest = readManifest(root);
  assert.equal(manifest.preset, 'custom');
  assert.equal(manifest.constraints[0]?.mode, 'ratchet');
  assert.equal(manifest.constraints[0]?.ratchetExtractor, 'oxlint');
  const hook = readFileSync(join(root, '.githooks/pre-commit'), 'utf8');
  assert.equal(hook.includes('node scripts/harness-ratchet.mjs'), true);
  assert.equal(hook.includes('|| true'), false);
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.equal(ci.includes('scripts/harness-ratchet.mjs'), true);
  assert.equal(ci.includes('continue-on-error: true'), false);
  assert.equal(existsSync(join(root, RATCHET_WRAPPER_PATH)), true);
  assert.equal((typescriptAdapter.template('ts/ratchet-wrapper')?.version ?? 0) > 0, true);

  const beforeAudit = auditProject(root);
  assert.equal(beforeAudit.summary.warnings, 0);
  assert.deepEqual(
    beforeAudit.findings.filter((f) => f.severity === 'error').map((f) => f.code),
    ['baseline-missing'],
  );

  const dryPlan = planBaseline(root);
  assert.deepEqual(dryPlan.constraints, [
    {
      constraintId: 'ts/lint',
      initialized: true,
      baselineBefore: 0,
      current: 2,
      baselineAfter: 2,
      removed: 0,
      unabsorbedNew: 0,
    },
  ]);
  assert.equal(existsSync(join(root, DEFAULT_RATCHET_BASELINE_PATH)), false);

  const applied = applyBaseline(dryPlan);
  assert.deepEqual(applied.audit.summary, { errors: 0, warnings: 0, info: 0 });
  const baselinePath = join(root, DEFAULT_RATCHET_BASELINE_PATH);
  const baselineRaw = readFileSync(baselinePath, 'utf8');
  assert.equal(sha256(baselineRaw), readManifest(root).baseline?.sha256);

  const wrapperCmd = ratchetWrapperCommand(manifest.constraints[0]!);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 0);

  appendFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  const afterNew = runCommand(root, wrapperCmd);
  assert.equal(afterNew.exitCode, 1);
  assert.match(afterNew.stderr, /1 new violation\(s\)/);
  assert.match(afterNew.stderr, /no-debugger/);

  const shrinkOnly = planBaseline(root);
  assert.equal(shrinkOnly.constraints[0]?.unabsorbedNew, 1);
  assert.equal(shrinkOnly.constraints[0]?.baselineAfter, 2);
  assert.equal(shrinkOnly.warnings.length, 1);
  applyBaseline(shrinkOnly);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 1);
  assert.equal(readFileSync(baselinePath, 'utf8').length, baselineRaw.length);

  writeFileSync(join(root, 'src/a.ts'), '// shifted down\n\n// another line\ndebugger;\n');
  assert.equal(runCommand(root, wrapperCmd).exitCode, 0);
  const shrinkPlan = planBaseline(root);
  assert.equal(shrinkPlan.constraints[0]?.removed, 1);
  assert.equal(shrinkPlan.constraints[0]?.baselineAfter, 1);
  applyBaseline(shrinkPlan);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const goodBaselineBytes = readFileSync(baselinePath, 'utf8');
  writeFileSync(baselinePath, `${goodBaselineBytes}\n`);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 1);
  assert.equal(
    auditProject(root).findings.some((f) => f.code === 'baseline-modified'),
    true,
  );
  assert.throws(
    () => planBaseline(root),
    (error: unknown) => hasErrorCode(error, 'baseline-modified'),
  );
  writeFileSync(baselinePath, goodBaselineBytes);
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(runSelftests(root)[0]?.passed, true);
});

test('upgrade switches enforce -> ratchet -> enforce cleanly and promotes pending ratchet via resolve', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');

  const plan = planUpgrade(root, { ratchet: ['ts/lint'] });
  assert.deepEqual(
    plan.changes.map((c) => c.path).sort(),
    [RATCHET_WRAPPER_PATH, '.githooks/pre-commit', '.github/workflows/ci.yml'].sort(),
  );
  assert.equal(
    plan.notices.some((n) => n.kind === 'baseline-update-required'),
    true,
  );
  applyUpgrade(plan);
  assert.equal(readManifest(root).constraints[0]?.mode, 'ratchet');
  assert.equal(existsSync(join(root, RATCHET_WRAPPER_PATH)), true);

  const preBaselineAudit = auditProject(root);
  assert.deepEqual(
    preBaselineAudit.findings.filter((f) => f.severity === 'error').map((f) => f.code),
    ['baseline-missing'],
  );
  applyBaseline(planBaseline(root));
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');
  assert.equal(readManifest(root).baseline, undefined);
  assert.equal(
    readFileSync(join(root, '.githooks/pre-commit'), 'utf8').includes('harness-ratchet'),
    false,
  );
  rmSync(join(root, DEFAULT_RATCHET_BASELINE_PATH));
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const preCommitPath = join(root, '.githooks/pre-commit');
  appendFileSync(preCommitPath, '# local customization\n');
  const sidecarPlan = planUpgrade(root, { ratchet: ['ts/lint'] });
  applyUpgrade(sidecarPlan);
  assert.equal(readManifest(root).constraints[0]?.mode, 'enforce');
  assert.equal(readManifest(root).constraints[0]?.pendingMode, 'ratchet');
  assert.equal(existsSync(`${preCommitPath}.new`), true);

  const ciPath = join(root, '.github/workflows/ci.yml');
  assert.equal(existsSync(`${ciPath}.new`), true);
  writeFileSync(preCommitPath, readFileSync(`${preCommitPath}.new`));
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`));
  applyResolve(planResolve(root));
  assert.equal(readManifest(root).constraints[0]?.mode, 'ratchet');
  assert.equal(readManifest(root).constraints[0]?.pendingMode, undefined);
  assert.deepEqual(
    auditProject(root)
      .findings.filter((f) => f.severity === 'error')
      .map((f) => f.code),
    ['baseline-missing'],
  );
  applyBaseline(planBaseline(root));
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('wrapper script hashes match core extractors for tsc, no-empty-catch, prettier, oxlint, and architecture', (t) => {
  const root = makeTypeScriptProject(t);
  const wrapperContent = typescriptAdapter
    .template('ts/ratchet-wrapper')
    ?.render({ projectName: 'x', packageManager: 'npm' });
  assert.ok(wrapperContent);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, RATCHET_WRAPPER_PATH), wrapperContent);
  chmodSync(join(root, RATCHET_WRAPPER_PATH), 0o755);

  const stubPath = 'emit-stub.mjs';
  const manifest = validateManifest({
    schemaVersion: 1,
    generator: { name: 'harness-kit', version: '0.1.0' },
    project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'npm' },
    preset: 'custom',
    constraints: [
      {
        id: 'stub/check',
        title: 'Stub',
        category: 'lint',
        stages: ['pre-commit'],
        mode: 'enforce',
        checkCommand: ['node', stubPath],
        remediation: 'Fix.',
        selftest: { mode: 'smoke' },
      },
    ],
    files: [],
  });
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(join(root, '.harness/manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const fixtures = [
    {
      extractor: 'tsc' as const,
      exitCode: 2,
      stdout:
        "src/foo.ts(10,3): error TS2769: No overload matches this call.\n  The last overload gave the following error.\n    Argument of type 'boolean' is not assignable to parameter of type 'string'.\nsrc/foo.ts(20,1): error TS2322: Type 'string' is not assignable to type 'number'.\n",
      stderr: '',
      extra: "src/bar.ts(1,1): error TS2304: Cannot find name 'z'.\n",
      regex: /src\/bar/,
    },
    {
      extractor: 'no-empty-catch' as const,
      exitCode: 1,
      stdout: '',
      stderr:
        'src/foo.ts:3:5: empty catch block. Handle the error or explain why it is safe to ignore.\n',
      extra:
        'src/bar.ts:8:1: empty catch block. Handle the error or explain why it is safe to ignore.\n',
      regex: /src\/bar/,
    },
    {
      extractor: 'prettier' as const,
      exitCode: 1,
      stdout: 'src/foo.ts\nsrc/bar.ts\n',
      stderr: '',
      extra: '[weird].ts\n',
      regex: /\[weird\]\.ts/,
    },
    {
      extractor: 'oxlint' as const,
      exitCode: 1,
      stdout: JSON.stringify({
        diagnostics: [
          {
            message: 'unexpected debugger',
            code: 'eslint(no-debugger)',
            filename: 'src/foo.ts',
            labels: [{ span: { line: 3, column: 1 } }],
          },
        ],
      }),
      stderr: '',
      extra: '',
      regex: /./,
    },
    {
      extractor: 'architecture' as const,
      exitCode: 1,
      stdout: '',
      stderr:
        'src/core/foo.ts:3:5: architecture rule "core-is-independent" forbids src/app/a b.ts\n' +
        'src/core/baz.ts:1:1: architecture rule "core-is-independent" forbids src/app/a\\nb.ts\n' +
        'src/core/c\\\\d.ts:2:1: architecture rule "core-is-independent" forbids src/app/other.ts\n',
      extra:
        'src/core/bar.ts:8:1: architecture rule "core-is-independent" forbids src/app/new.ts\n',
      regex: /src\/app\/new\.ts/,
    },
  ];

  for (const fixture of fixtures) {
    const usesStderr =
      fixture.extractor === 'no-empty-catch' || fixture.extractor === 'architecture';
    const body = usesStderr
      ? `process.stderr.write(${JSON.stringify(fixture.stderr)}); process.exit(1);\n`
      : `process.stdout.write(${JSON.stringify(fixture.stdout)}); process.exit(${fixture.exitCode});\n`;
    writeFileSync(join(root, stubPath), body);

    const parsed = parseViolations(
      fixture.extractor,
      { exitCode: fixture.exitCode, stdout: fixture.stdout, stderr: fixture.stderr },
      root,
    );
    const baselineData = baselineText({
      version: 1,
      constraints: {
        'stub/check': parsed.map((item) => ({ hash: item.hash, label: item.label })),
      },
    });
    const baselineRel = `.harness/baseline-${fixture.extractor}.json`;
    writeFileSync(join(root, baselineRel), baselineData);
    writeProjectManifest(root, (m) => ({
      ...m,
      constraints: [
        {
          ...m.constraints[0]!,
          checkCommand: ['node', stubPath],
          mode: 'ratchet',
          ratchetExtractor: fixture.extractor,
        },
      ],
      baseline: { path: baselineRel, sha256: sha256(baselineData) },
    }));

    const wrapArgs = [
      'scripts/harness-ratchet.mjs',
      '--id',
      'stub/check',
      '--extractor',
      fixture.extractor,
      '--baseline',
      baselineRel,
      '--',
      'node',
      stubPath,
    ];
    const pass = runCommand(root, wrapArgs);
    assert.equal(pass.exitCode, 0, `${fixture.extractor} parity failed: ${pass.stderr}`);

    if (fixture.extra.length > 0) {
      const nextBody = usesStderr
        ? `process.stderr.write(${JSON.stringify(fixture.stderr + fixture.extra)}); process.exit(1);\n`
        : `process.stdout.write(${JSON.stringify(fixture.stdout + fixture.extra)}); process.exit(${fixture.exitCode});\n`;
      writeFileSync(join(root, stubPath), nextBody);
      const failRun = runCommand(root, wrapArgs);
      assert.equal(failRun.exitCode, 1, `${fixture.extractor} extra violation not caught`);
      assert.equal(
        fixture.regex.test(failRun.stderr),
        true,
        `${fixture.extractor} missing expected label: ${failRun.stderr}`,
      );
    }
  }

  const tscBaselineRel = '.harness/baseline-tsc.json';
  writeProjectManifest(root, (m) => ({
    ...m,
    baseline: {
      path: tscBaselineRel,
      sha256: sha256(readFileSync(join(root, tscBaselineRel), 'utf8')),
    },
  }));
  const tscWrapBase = [
    'scripts/harness-ratchet.mjs',
    '--id',
    'stub/check',
    '--extractor',
    'tsc',
    '--baseline',
    tscBaselineRel,
    '--',
    'node',
    stubPath,
  ];
  writeFileSync(
    join(root, stubPath),
    `process.stdout.write(${JSON.stringify(
      "src/foo.ts(10,3): error TS2769: No overload matches this call.\n  The last overload gave the following error.\n    Argument of type 'string' is not assignable to parameter of type 'string'.\nsrc/foo.ts(20,1): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    )}); process.exit(2);\n`,
  );
  const changedContinuationRun = runCommand(root, tscWrapBase);
  assert.equal(changedContinuationRun.exitCode, 1);
  assert.equal(changedContinuationRun.stderr.includes('TS2769'), true);

  writeFileSync(
    join(root, stubPath),
    `process.stdout.write(${JSON.stringify(
      "src/foo.ts(10,3): error TS2322: Type 'string' is not assignable to type 'number'.\nerror TS5083: Cannot read file './missing-base.json'.\n",
    )}); process.exit(2);\n`,
  );
  const globalErrorRun = runCommand(root, tscWrapBase);
  assert.equal(globalErrorRun.exitCode, 1);
  assert.equal(globalErrorRun.stderr.includes('Underlying check failed'), true);

  writeFileSync(join(root, stubPath), `process.kill(process.pid, 'SIGKILL');\n`);
  const signalRun = runCommand(root, tscWrapBase);
  assert.equal(signalRun.exitCode, 1);
  assert.equal(signalRun.stderr.includes('exit null'), true);
});

test('wrapper toolCommand rewrites flags without swallowing following flags', (t) => {
  const root = makeTypeScriptProject(t);
  const wrapperContent = typescriptAdapter
    .template('ts/ratchet-wrapper')
    ?.render({ projectName: 'x', packageManager: 'npm' });
  assert.ok(wrapperContent);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, RATCHET_WRAPPER_PATH), wrapperContent);

  const stubPath = 'argv-stub.mjs';
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(
    join(root, stubPath),
    `import { writeFileSync } from 'node:fs';\nwriteFileSync('recorded-argv.json', JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(JSON.stringify({ diagnostics: [] }));\nprocess.exit(0);\n`,
  );
  const baselineRel = '.harness/baseline-argv.json';
  const baselineData = baselineText({
    version: 1,
    constraints: { 'stub/check': [] },
  });
  writeFileSync(join(root, baselineRel), baselineData);
  writeFileSync(
    join(root, '.harness/manifest.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        generator: { name: 'harness-kit', version: '0.1.0' },
        project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'npm' },
        preset: 'custom',
        constraints: [
          {
            id: 'stub/check',
            title: 'Stub',
            category: 'lint',
            stages: ['pre-commit'],
            mode: 'ratchet',
            checkCommand: ['node', stubPath],
            ratchetExtractor: 'tsc',
            remediation: 'Fix.',
            selftest: { mode: 'smoke' },
          },
        ],
        files: [],
        baseline: { path: baselineRel, sha256: sha256(baselineData) },
      },
      null,
      2,
    )}\n`,
  );

  const runWrapper = (extractor: string, toolArgs: string[]) =>
    runCommand(root, [
      'node',
      RATCHET_WRAPPER_PATH,
      '--id',
      'stub/check',
      '--extractor',
      extractor,
      '--baseline',
      baselineRel,
      '--',
      'node',
      stubPath,
      ...toolArgs,
    ]);

  const tscRun = runWrapper('tsc', ['--pretty', '--noEmit']);
  assert.equal(tscRun.exitCode, 0, tscRun.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'recorded-argv.json'), 'utf8')), [
    '--pretty',
    'false',
    '--noEmit',
  ]);

  const tscEqRun = runWrapper('tsc', ['--pretty=true', '--noEmit']);
  assert.equal(tscEqRun.exitCode, 0, tscEqRun.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'recorded-argv.json'), 'utf8')), [
    '--pretty=false',
    '--noEmit',
  ]);

  const oxRun = runWrapper('oxlint', ['--format=json']);
  assert.equal(oxRun.exitCode, 0, oxRun.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'recorded-argv.json'), 'utf8')), [
    '--format=json',
  ]);

  const prettierRun = runWrapper('prettier', ['-c', '.']);
  assert.equal(prettierRun.exitCode, 0, prettierRun.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'recorded-argv.json'), 'utf8')), [
    '--list-different',
    '.',
  ]);
});

test('real TypeScript compiler multiline output and global config errors match core and wrapper', (t) => {
  const root = makeTypeScriptProject(t);
  const tscBin = join(PROJECT_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const wrapperContent = typescriptAdapter
    .template('ts/ratchet-wrapper')
    ?.render({ projectName: 'x', packageManager: 'npm' });
  assert.ok(wrapperContent);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, RATCHET_WRAPPER_PATH), wrapperContent);
  writeFileSync(
    join(root, 'tsconfig.json'),
    `${JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, target: 'ES2022' }, include: ['src/**/*.ts'] })}\n`,
  );
  writeFileSync(
    join(root, 'src/overload.ts'),
    'function pick(x: string): string;\nfunction pick(x: number): number;\nfunction pick(x: string | number): string | number { return x; }\nexport const v = pick(true);\n',
  );

  const extractorCommand = ratchetExtractorCommand(['node', tscBin, '--noEmit'], 'tsc');
  const runResult = runCommand(root, extractorCommand);
  assert.equal(runResult.exitCode, 2, `${runResult.stdout}\n${runResult.stderr}`);
  const parsed = parseViolations('tsc', runResult, root);
  assert.equal(parsed.length, 1);
  assert.match(parsed[0]?.label ?? '', /TS2769/);
  assert.match(
    parsed[0]?.label ?? '',
    /Argument of type 'boolean' is not assignable to parameter of type 'number'/,
  );

  const baselineData = baselineText({
    version: 1,
    constraints: { 'ts/typecheck': parsed.map((item) => ({ hash: item.hash, label: item.label })) },
  });
  const baselineRel = DEFAULT_RATCHET_BASELINE_PATH;
  mkdirSync(join(root, '.harness'), { recursive: true });
  writeFileSync(join(root, baselineRel), baselineData);
  writeFileSync(
    join(root, '.harness/manifest.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        generator: { name: 'harness-kit', version: '0.1.0' },
        project: { name: 'temp-project', stack: 'typescript-node', packageManager: 'npm' },
        preset: 'custom',
        constraints: [
          {
            id: 'ts/typecheck',
            title: 'Type check',
            category: 'typecheck',
            stages: ['pre-push'],
            mode: 'ratchet',
            checkCommand: ['node', tscBin, '--noEmit'],
            ratchetExtractor: 'tsc',
            remediation: 'Fix.',
            selftest: { mode: 'smoke' },
          },
        ],
        files: [],
        baseline: { path: baselineRel, sha256: sha256(baselineData) },
      },
      null,
      2,
    )}\n`,
  );
  const wrapArgs = [
    'node',
    RATCHET_WRAPPER_PATH,
    '--id',
    'ts/typecheck',
    '--extractor',
    'tsc',
    '--baseline',
    baselineRel,
    '--',
    'node',
    tscBin,
    '--noEmit',
  ];
  const passRun = runCommand(root, wrapArgs);
  assert.equal(passRun.exitCode, 0, passRun.stderr);

  appendFileSync(join(root, 'src/overload.ts'), 'export const bad: number = "not a number";\n');
  const failRun = runCommand(root, wrapArgs);
  assert.equal(failRun.exitCode, 1, failRun.stderr);
  assert.match(failRun.stderr, /TS2322/);

  const badConfigRun = runCommand(
    root,
    ratchetExtractorCommand(['node', tscBin, '--noEmit', '-p', 'missing-tsconfig.json'], 'tsc'),
  );
  assert.throws(
    () => parseViolations('tsc', badConfigRun, root),
    (error: unknown) => hasErrorCode(error, 'ratchet-tool-failed'),
  );
  const wrapperBadConfigRun = runCommand(root, [
    'node',
    RATCHET_WRAPPER_PATH,
    '--id',
    'ts/typecheck',
    '--extractor',
    'tsc',
    '--baseline',
    baselineRel,
    '--',
    'node',
    tscBin,
    '--noEmit',
    '-p',
    'missing-tsconfig.json',
  ]);
  assert.equal(wrapperBadConfigRun.exitCode, 1);
  assert.equal(wrapperBadConfigRun.stderr.includes('Underlying check failed'), true);
});

test('add and retire manage ratchet mode and wrapper cleanup', (t) => {
  const root = makeOfflineToolProject(t);
  initializeProject(root, { constraints: ['ts/format'], installHooks: false });

  const addPlan = planAdd(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });
  assert.equal(
    addPlan.warnings.some((w) => w.includes('baseline --apply')),
    true,
  );
  applyAdd(addPlan);
  assert.equal(existsSync(join(root, RATCHET_WRAPPER_PATH)), true);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'ratchet');

  const retired = applyRetire(planRetire(root, { constraints: ['ts/lint'] }));
  assert.equal(retired.removed.includes(RATCHET_WRAPPER_PATH), true);
  assert.equal(existsSync(join(root, RATCHET_WRAPPER_PATH)), false);
  assert.equal(
    readManifest(root).files.some((f) => f.path === RATCHET_WRAPPER_PATH),
    false,
  );
});

test('planBaseline rejects non-ratchet --constraints filters and baseline-not-required projects', (t) => {
  const root = makeOfflineToolProject(t);
  initializeProject(root, { constraints: ['ts/lint'], installHooks: false });
  assert.throws(
    () => planBaseline(root),
    (error: unknown) => hasErrorCode(error, 'baseline-not-required'),
  );
  assert.throws(
    () => planBaseline(root, { constraints: ['ts/format'] }),
    (error: unknown) => hasErrorCode(error, 'constraint-not-selected'),
  );
});

test('deleting a recorded baseline file fails closed instead of re-capturing new violations', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  initializeProject(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });
  applyBaseline(planBaseline(root));

  const baselinePath = join(root, DEFAULT_RATCHET_BASELINE_PATH);
  const originalBytes = readFileSync(baselinePath, 'utf8');
  appendFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  const manifest = readManifest(root);
  const wrapperCmd = ratchetWrapperCommand(manifest.constraints[0]!);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 1);

  rmSync(baselinePath);
  assert.throws(
    () => planBaseline(root),
    (error: unknown) => hasErrorCode(error, 'baseline-missing'),
  );
  assert.equal(existsSync(baselinePath), false);
  assert.equal(
    auditProject(root).findings.some((f) => f.code === 'baseline-missing'),
    true,
  );

  writeFileSync(baselinePath, originalBytes);
  const recoverPlan = planBaseline(root);
  assert.equal(recoverPlan.constraints[0]?.unabsorbedNew, 1);
  assert.equal(recoverPlan.constraints[0]?.initialized, false);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 1);
  assert.equal(auditProject(root).summary.errors, 0);
});

test('unrecorded planted baseline file is overwritten from real tool output without foreign hashes', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  initializeProject(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });
  assert.equal(readManifest(root).baseline, undefined);

  const plantedRaw = `${JSON.stringify(
    {
      version: 1,
      constraints: { 'ts/lint': [{ hash: 'planted-hash-123', label: 'planted' }] },
    },
    null,
    2,
  )}\n`;
  const baselinePath = join(root, DEFAULT_RATCHET_BASELINE_PATH);
  writeFileSync(baselinePath, plantedRaw);

  const plan = planBaseline(root);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0]?.action, 'update');
  assert.equal(plan.changes[0]?.expectedHash, sha256(plantedRaw));
  assert.equal(plan.constraints[0]?.initialized, true);
  applyBaseline(plan);

  const written = readFileSync(baselinePath, 'utf8');
  assert.equal(written.includes('planted-hash-123'), false);
  assert.equal(written.includes('no-debugger'), true);
  assert.equal(auditProject(root).summary.errors, 0);
  assert.equal(
    runCommand(root, ratchetWrapperCommand(readManifest(root).constraints[0]!)).exitCode,
    0,
  );
});

test('prettier ratchet catches newly added bracket-prefixed file names', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'normal.ts'), 'export const value = 1\n');
  const init = initializeProject(root, {
    constraints: ['ts/format'],
    ratchet: ['ts/format'],
    installHooks: false,
  });
  assert.equal(init.requiredPackages.includes('prettier'), true);
  const formatCheck = readManifest(root).constraints[0]!.checkCommand;

  applyBaseline(planBaseline(root));
  const manifest = readManifest(root);
  const wrapperCmd = ratchetWrapperCommand(manifest.constraints[0]!);
  assert.equal(runCommand(root, formatCheck).exitCode, 1);
  assert.equal(runCommand(root, wrapperCmd).exitCode, 0);

  writeFileSync(join(root, '[weird].ts'), 'export const weird = 2\n');
  assert.equal(runCommand(root, formatCheck).exitCode, 1);
  const wrapped = runCommand(root, wrapperCmd);
  assert.equal(wrapped.exitCode, 1, wrapped.stdout);
  assert.equal(wrapped.stderr.includes('[weird].ts'), true, wrapped.stderr);
});

test('retire clears manifest.baseline only when no ratchet or pending ratchet constraints remain', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  writeFileSync(join(root, 'normal.ts'), 'export const value = 1\n');
  initializeProject(root, {
    constraints: ['ts/lint', 'ts/format'],
    ratchet: ['ts/lint', 'ts/format'],
    installHooks: false,
  });
  applyBaseline(planBaseline(root));

  applyRetire(planRetire(root, { constraints: ['ts/lint'] }));
  assert.notEqual(readManifest(root).baseline, undefined);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyRetire(planRetire(root, { constraints: ['ts/format'] }));
  assert.equal(readManifest(root).baseline, undefined);
  const baselinePath = join(root, DEFAULT_RATCHET_BASELINE_PATH);
  if (existsSync(baselinePath)) rmSync(baselinePath);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('audit ratchet-wrapper-missing message distinguishes tracked from untracked wrapper', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src/a.ts'), 'debugger;\n');
  initializeProject(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });
  applyBaseline(planBaseline(root));

  const wrapperPath = join(root, RATCHET_WRAPPER_PATH);
  rmSync(wrapperPath);
  const trackedFinding = auditProject(root).findings.find(
    (f) => f.code === 'ratchet-wrapper-missing',
  );
  assert.match(trackedFinding?.message ?? '', /Restore it from version control/);
  assert.match(trackedFinding?.message ?? '', /upgrade\/add do not recreate missing tracked files/);

  writeProjectManifest(root, (m) => ({
    ...m,
    files: m.files.filter((f) => f.path !== RATCHET_WRAPPER_PATH),
  }));
  const untrackedFinding = auditProject(root).findings.find(
    (f) => f.code === 'ratchet-wrapper-missing',
  );
  assert.match(untrackedFinding?.message ?? '', /Run harness-kit upgrade --apply \(or add\)/);
});

function runBaselineCli(root: string, extraArgs: string[] = []) {
  const result = spawnSync(
    process.execPath,
    [
      join(PROJECT_ROOT, 'src', 'cli', 'main.ts'),
      'baseline',
      '--root',
      root,
      '--json',
      ...extraArgs,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

test('baseline --apply exits non-zero on post-apply audit errors but zero on warnings or dry run', (t) => {
  const root = makeOfflineToolProject(t);
  writeFileSync(join(root, 'src', 'a.ts'), 'debugger;\n');
  initializeProject(root, {
    constraints: ['ts/lint'],
    ratchet: ['ts/lint'],
    installHooks: false,
  });

  const dryRun = runBaselineCli(root);
  assert.equal(dryRun.status, 0, dryRun.stderr);

  const initialApply = runBaselineCli(root, ['--apply']);
  assert.equal(initialApply.status, 0, initialApply.stderr || initialApply.stdout);
  const initialJson = JSON.parse(initialApply.stdout) as {
    applied: { audit: { summary: { errors: number } } };
  };
  assert.equal(initialJson.applied.audit.summary.errors, 0);

  writeFileSync(join(root, '.githooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
  assert.ok(auditProject(root).summary.errors > 0);

  const brokenDryRun = runBaselineCli(root);
  assert.equal(brokenDryRun.status, 0, brokenDryRun.stderr);

  const brokenApply = runBaselineCli(root, ['--apply']);
  assert.equal(brokenApply.status, 1, brokenApply.stderr || brokenApply.stdout);
  const brokenJson = JSON.parse(brokenApply.stdout) as {
    applied: { audit: { summary: { errors: number } } };
  };
  assert.ok(brokenJson.applied.audit.summary.errors > 0);

  const warnRoot = makeOfflineToolProject(t);
  writeFileSync(join(warnRoot, 'src', 'a.ts'), 'debugger;\n');
  initializeProject(warnRoot, {
    constraints: ['ts/lint', 'ts/format'],
    ratchet: ['ts/lint'],
    report: ['ts/format'],
    installHooks: false,
  });
  const warnApply = runBaselineCli(warnRoot, ['--apply']);
  assert.equal(warnApply.status, 0, warnApply.stderr || warnApply.stdout);
  const warnJson = JSON.parse(warnApply.stdout) as {
    applied: { audit: { summary: { errors: number; warnings: number } } };
  };
  assert.equal(warnJson.applied.audit.summary.errors, 0);
  assert.ok(warnJson.applied.audit.summary.warnings > 0);
});
