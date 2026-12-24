import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import prettier from 'prettier';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { buildProjectPlan } from '../src/app/plan.ts';
import { applyRetire, planRetire } from '../src/app/retire.ts';
import { runSelftests } from '../src/app/selftest.ts';
import { planUpgrade } from '../src/app/upgrade.ts';
import { runCommand } from '../src/core/commands.ts';
import { validateManifest } from '../src/core/manifest.ts';
import { readManifest } from '../src/core/manifest.ts';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

const ID = 'repo/sprint-contract';
const SCRIPT = 'scripts/check-sprint-evidence.mjs';
const GOOD_DIR = '.harness/fixtures/sprint-evidence/good';
const BAD_DIR = '.harness/fixtures/sprint-evidence/bad';

const SEEDED_FILES: ReadonlyArray<readonly [string, string]> = [
  ['docs/sprints/README.md', 'repo/sprint-readme'],
  ['docs/sprints/example.contract.json', 'repo/sprint-example-contract'],
  ['docs/sprints/example.evaluation.json', 'repo/sprint-example-evaluation'],
];

const FIXTURE_FILES: ReadonlyArray<readonly [string, string]> = [
  [
    '.harness/fixtures/sprint-evidence/good/sprint.contract.json',
    'repo/sprint-fixture-good-contract',
  ],
  [
    '.harness/fixtures/sprint-evidence/good/sprint.evaluation.json',
    'repo/sprint-fixture-good-evaluation',
  ],
  [
    '.harness/fixtures/sprint-evidence/bad/sprint.contract.json',
    'repo/sprint-fixture-bad-contract',
  ],
  [
    '.harness/fixtures/sprint-evidence/bad/sprint.evaluation.json',
    'repo/sprint-fixture-bad-evaluation',
  ],
];

function makeContract() {
  return {
    version: 1,
    id: 'sprint-mutation',
    summary: 'Sprint contract used for mutation checks.',
    userGoals: ['Verify sprint evidence is checked honestly.'],
    scope: ['Sprint evidence schema and thresholds.'],
    nonGoals: ['Running declared commands.'],
    acceptance: [
      { id: 'a1', given: 'base', when: 'run', then: 'pass one', required: true },
      { id: 'a2', given: 'base', when: 'run', then: 'pass two', required: false },
    ],
    thresholds: { productDepth: 70, functionality: 80, visualDesign: 60, codeQuality: 75 },
    drivers: ['cli', 'ui'],
    commands: [
      ['cmd-a', 'one'],
      ['cmd-b', 'two'],
    ],
    frozen: true,
  };
}

function makeEvaluation() {
  return {
    version: 1,
    contractId: 'sprint-mutation',
    contractSha256: '',
    commitSha: '0123456789abcdef0123456789abcdef01234567',
    dimensions: {
      productDepth: { score: 75, evidence: ['depth ok'] },
      functionality: { score: 85, evidence: ['functionality ok'] },
      visualDesign: { score: 70, evidence: ['visual ok'] },
      codeQuality: { score: 80, evidence: ['quality ok'] },
    },
    acceptance: [
      { id: 'a1', passed: true, evidence: ['a1 evidence'] },
      { id: 'a2', passed: true, evidence: ['a2 evidence'] },
    ],
    commandResults: [
      { command: ['cmd-a', 'one'], exitCode: 0, evidence: ['exit 0 for cmd-a'] },
      { command: ['cmd-b', 'two'], exitCode: 0, evidence: ['exit 0 for cmd-b'] },
    ],
    passed: true,
    unverified: [] as string[],
  };
}

interface PairWorkspace {
  root: string;
  dirAbs: string;
  dirRel: string;
  contract: ReturnType<typeof makeContract>;
  evaluation: ReturnType<typeof makeEvaluation>;
  contractRawOverride?: string;
  evalRawOverride?: string;
  updateHash: boolean;
  run: () => ReturnType<typeof runCommand>;
  write: () => void;
}

function setupPair(root: string, relDir = 'cases/default'): PairWorkspace {
  const dirAbs = join(root, relDir);
  mkdirSync(dirAbs, { recursive: true });
  const ws: PairWorkspace = {
    root,
    dirAbs,
    dirRel: relative(root, dirAbs),
    contract: makeContract(),
    evaluation: makeEvaluation(),
    updateHash: true,
    write() {
      const raw = ws.contractRawOverride ?? `${JSON.stringify(ws.contract, null, 2)}\n`;
      const bytes = Buffer.from(raw, 'utf8');
      writeFileSync(join(dirAbs, 'sprint.contract.json'), bytes);
      if (ws.updateHash) {
        ws.evaluation.contractSha256 = createHash('sha256').update(bytes).digest('hex');
      }
      const evalRaw = ws.evalRawOverride ?? `${JSON.stringify(ws.evaluation, null, 2)}\n`;
      writeFileSync(join(dirAbs, 'sprint.evaluation.json'), evalRaw);
    },
    run() {
      ws.write();
      return runCommand(root, ['node', SCRIPT, ws.dirRel]);
    },
  };
  ws.write();
  return ws;
}

test('repo/sprint-contract plan/files/packages/stages/modes and manifest invariants', (t) => {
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

  const { projectPlan } = buildProjectPlan(root, { constraints: [ID] });
  assert.equal(projectPlan.preset, 'custom');
  assert.equal(projectPlan.constraints.length, 1);
  assert.deepEqual(projectPlan.requiredPackages, []);
  assert.equal(projectPlan.installCommand, null);
  assert.equal(projectPlan.conflicts.length, 0);

  const def = projectPlan.constraints[0];
  assert.ok(def);
  assert.equal(def.id, ID);
  assert.equal(def.category, 'test');
  assert.deepEqual(def.stages, []);
  assert.equal(def.mode, 'enforce');
  assert.deepEqual(def.checkCommand, ['node', SCRIPT]);
  assert.deepEqual(def.packages, []);
  assert.equal(def.ratchetExtractor, undefined);
  assert.equal(def.selftest.mode, 'fixture');
  assert.deepEqual(def.selftest.command, ['node', SCRIPT]);
  assert.deepEqual(def.selftest.positiveArgs, [GOOD_DIR]);
  assert.deepEqual(def.selftest.negativeArgs, [BAD_DIR]);
  assert.equal(def.selftest.negativeMustContain, 'evaluation failed: functionality');

  assert.equal(projectPlan.files.length, 8);
  assert.deepEqual(
    projectPlan.files.map(({ path, templateId, ownership }) => ({ path, templateId, ownership })),
    [
      { path: SCRIPT, templateId: 'repo/check-sprint-evidence', ownership: 'managed' },
      ...SEEDED_FILES.map(([path, templateId]) => ({ path, templateId, ownership: 'seeded' })),
      ...FIXTURE_FILES.map(([path, templateId]) => ({ path, templateId, ownership: 'managed' })),
    ],
  );
  for (const forbidden of [
    '.githooks/pre-commit',
    '.githooks/pre-push',
    '.github/workflows/ci.yml',
  ]) {
    assert.equal(
      projectPlan.files.some((f) => f.path === forbidden),
      false,
      forbidden,
    );
  }

  const noCi = buildProjectPlan(root, { constraints: [ID], noCi: true });
  assert.deepEqual(noCi.projectPlan.constraints[0]?.stages, []);
  assert.deepEqual(noCi.projectPlan.files, projectPlan.files);
  assert.deepEqual(noCi.projectPlan.requiredPackages, []);

  assert.throws(
    () => buildProjectPlan(root, { constraints: [ID], ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );

  const soloRoot = makeTypeScriptProject(t);
  const initResult = initializeProject(soloRoot, { constraints: [ID], installHooks: false });
  assert.equal(initResult.requiredPackages.length, 0);
  assert.equal(initResult.installCommand, null);
  const manifest = readManifest(soloRoot);
  assert.equal(manifest.preset, 'custom');
  assert.equal(manifest.hooks, undefined);
  assert.equal(manifest.files.length, 8);
  assert.equal(manifest.files.find((f) => f.path === SCRIPT)?.mode, 0o755);
  assert.equal((statSync(join(soloRoot, SCRIPT)).mode & 0o111) !== 0, true);
  assert.equal(existsSync(join(soloRoot, '.githooks')), false);
  assert.equal(existsSync(join(soloRoot, '.github')), false);

  const soloManifest = readManifest(soloRoot);
  assert.throws(
    () =>
      validateManifest({
        ...soloManifest,
        constraints: [{ ...soloManifest.constraints[0]!, mode: 'ratchet' }],
      }),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('generated sprint script, README, and example/fixture JSONs pass project Prettier options', async (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });
  const projectConfig = {
    semi: true,
    singleQuote: true,
    trailingComma: 'all' as const,
    printWidth: 100,
    ...(await prettier.resolveConfig(join(root, '.prettierrc.json'))),
  };
  const paths = [
    SCRIPT,
    ...SEEDED_FILES.map((entry) => entry[0]!),
    ...FIXTURE_FILES.map((entry) => entry[0]!),
  ];
  for (const path of paths) {
    const parser = path.endsWith('.mjs') ? 'babel' : path.endsWith('.md') ? 'markdown' : 'json';
    assert.equal(
      await prettier.check(readFileSync(join(root, path), 'utf8'), { ...projectConfig, parser }),
      true,
      `expected Prettier-clean file: ${path}`,
    );
  }
});

test('report mode and no-ci on repo/sprint-contract avoid report-mode warnings and hook wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], report: [ID], noCi: true, installHooks: false });
  const manifest = readManifest(root);
  assert.equal(manifest.constraints[0]?.mode, 'report');
  assert.deepEqual(manifest.constraints[0]?.stages, []);
  assert.equal(existsSync(join(root, '.githooks')), false);
  assert.equal(existsSync(join(root, '.github')), false);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(runSelftests(root)[0]?.passed, true);

  const planAddRatchetRoot = makeTypeScriptProject(t);
  initializeProject(planAddRatchetRoot, { constraints: ['ts/lint'], installHooks: false });
  assert.throws(
    () => planAdd(planAddRatchetRoot, { constraints: [ID], ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );

  const upgradeRatchetRoot = makeTypeScriptProject(t);
  initializeProject(upgradeRatchetRoot, { constraints: [ID], installHooks: false });
  assert.throws(
    () => planUpgrade(upgradeRatchetRoot, { ratchet: [ID] }),
    (error: unknown) => hasErrorCode(error, 'invalid-ratchet-constraint'),
  );
});

test('solo init default checkCommand and real offline selftests pass; negative fixture is schema-valid business failure', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });

  const check = runCommand(root, ['node', SCRIPT]);
  assert.equal(check.exitCode, 0, check.stderr);
  const selftests = runSelftests(root);
  assert.equal(selftests.length, 1);
  assert.equal(selftests[0]?.mode, 'fixture');
  assert.equal(selftests[0]?.passed, true);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  const good = runCommand(root, ['node', SCRIPT, GOOD_DIR]);
  assert.equal(good.exitCode, 0, good.stderr);
  const bad = runCommand(root, ['node', SCRIPT, BAD_DIR]);
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.stderr.includes('evaluation failed: functionality'), true);
  for (const badDiagnostic of [
    'invalid JSON',
    'contractSha256 mismatch',
    'mismatch (expected',
    'schema',
  ]) {
    assert.equal(
      bad.stderr.includes(badDiagnostic),
      false,
      `unexpected schema error in bad fixture: ${badDiagnostic}`,
    );
  }
  const badEval = JSON.parse(readFileSync(join(root, BAD_DIR, 'sprint.evaluation.json'), 'utf8'));
  assert.equal(badEval.passed, false);
  assert.equal(badEval.unverified.length, 0);
  assert.ok(badEval.commandResults.every((r: { exitCode: number }) => r.exitCode === 0));
});

test('sprint evidence check script mutation matrix (business, schema, hash, pairing, thresholds)', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });

  interface Case {
    name: string;
    expectExit: number;
    expectPattern: RegExp;
    mutate: (ws: PairWorkspace) => void;
  }

  let caseIndex = 0;
  const cases: Case[] = [];
  const failCase = (
    name: string,
    expectPattern: RegExp,
    mutate: (ws: PairWorkspace) => void,
  ): Case => ({ name, expectExit: 1, expectPattern, mutate });
  const passCase = (name: string, mutate: (ws: PairWorkspace) => void): Case => ({
    name,
    expectExit: 0,
    expectPattern: /Sprint evidence checks passed/,
    mutate,
  });

  cases.push(
    failCase('invalid contract JSON', /invalid JSON/, (ws) => {
      ws.contractRawOverride = '{ not json\n';
    }),
    failCase('invalid evaluation JSON', /invalid JSON/, (ws) => {
      ws.evalRawOverride = '{"version": 1,\n';
    }),
    failCase('contract version not 1', /version must be 1/, (ws) => {
      (ws.contract as { version: number }).version = 2;
    }),
    failCase('contract id bad pattern', /id must match/, (ws) => {
      ws.contract.id = 'bad id!';
    }),
    failCase('blank summary', /summary must be a non-blank string/, (ws) => {
      ws.contract.summary = '   ';
    }),
    failCase('empty userGoals', /userGoals/, (ws) => {
      ws.contract.userGoals = [];
    }),
    failCase('blank scope item', /scope/, (ws) => {
      ws.contract.scope = ['ok', ' '];
    }),
    failCase('nonGoals non-string', /nonGoals/, (ws) => {
      (ws.contract.nonGoals as unknown[]) = [1];
    }),
    failCase('frozen false', /frozen must be true/, (ws) => {
      (ws.contract as { frozen: boolean }).frozen = false;
    }),
    failCase('empty contract acceptance', /acceptance must be a non-empty array/, (ws) => {
      ws.contract.acceptance = [];
    }),
    failCase('duplicate contract acceptance id', /duplicate acceptance id a1/, (ws) => {
      ws.contract.acceptance.push({ ...ws.contract.acceptance[0]! });
    }),
    failCase('contract acceptance required non-boolean', /boolean required/, (ws) => {
      (ws.contract.acceptance[0] as { required: unknown }).required = 'yes';
    }),
    failCase('contract given blank', /non-blank id\/given\/when\/then/, (ws) => {
      ws.contract.acceptance[0]!.given = ' ';
    }),
    failCase('threshold negative', /thresholds\.productDepth/, (ws) => {
      ws.contract.thresholds.productDepth = -1;
    }),
    failCase('threshold above 100', /thresholds\.codeQuality/, (ws) => {
      ws.contract.thresholds.codeQuality = 100.5;
    }),
    failCase('drivers bad enum', /drivers must be a non-empty array/, (ws) => {
      (ws.contract.drivers as string[]) = ['web'];
    }),
    failCase('drivers empty', /drivers must be a non-empty array/, (ws) => {
      ws.contract.drivers = [];
    }),
    failCase('commands empty', /commands must be a non-empty array/, (ws) => {
      ws.contract.commands = [];
    }),
    failCase('command item empty array', /non-blank string arrays/, (ws) => {
      ws.contract.commands[0] = [];
    }),
    failCase('command blank arg', /non-blank string arrays/, (ws) => {
      ws.contract.commands[0] = ['cmd', '  '];
    }),
    failCase('hash mismatch from trailing space byte', /contractSha256 mismatch/, (ws) => {
      ws.contractRawOverride = `${JSON.stringify(ws.contract, null, 2)}\n `;
      ws.updateHash = false;
    }),
    failCase('contractSha256 non-hex format', /contractSha256 must be 64 lowercase hex/, (ws) => {
      ws.updateHash = false;
      ws.evaluation.contractSha256 = 'zzzz';
    }),
    failCase('contractId mismatch', /contractId mismatch/, (ws) => {
      ws.evaluation.contractId = 'different-sprint';
    }),
    ...['1234567', 'A'.repeat(40), 'g'.repeat(40), 'a'.repeat(41), ''].map((sha) =>
      failCase(
        `commitSha bad format ${JSON.stringify(sha)}`,
        /commitSha must be 40 lowercase hex/,
        (ws) => {
          ws.evaluation.commitSha = sha;
        },
      ),
    ),
    failCase('acceptance result missing', /missing acceptance result id a1/, (ws) => {
      ws.evaluation.acceptance = ws.evaluation.acceptance.filter((a) => a.id !== 'a1');
    }),
    failCase('acceptance result unknown extra', /unknown acceptance result id a3/, (ws) => {
      ws.evaluation.acceptance.push({ id: 'a3', passed: true, evidence: ['extra'] });
    }),
    failCase('acceptance result duplicate', /duplicate acceptance result id a1/, (ws) => {
      ws.evaluation.acceptance.push({ id: 'a1', passed: true, evidence: ['dup'] });
    }),
    failCase(
      'required acceptance failed blocks',
      /evaluation failed: .*required acceptance failed: a1/,
      (ws) => {
        ws.evaluation.acceptance[0]!.passed = false;
        ws.evaluation.passed = false;
      },
    ),
    passCase('optional acceptance failed does not block', (ws) => {
      ws.evaluation.acceptance[1]!.passed = false;
    }),
    failCase('commandResults missing item', /missing commandResults\[1\]/, (ws) => {
      ws.evaluation.commandResults.pop();
    }),
    failCase(
      'commandResults wrong order',
      /commandResults\[0\] does not match contract\.commands\[0\]/,
      (ws) => {
        const first = ws.evaluation.commandResults[0]!;
        ws.evaluation.commandResults[0] = ws.evaluation.commandResults[1]!;
        ws.evaluation.commandResults[1] = first;
      },
    ),
    failCase('commandResults args mismatch', /commandResults\[0\] does not match/, (ws) => {
      ws.evaluation.commandResults[0]!.command = ['cmd-a', 'CHANGED'];
    }),
    failCase(
      'commandResults non-zero exit blocks',
      /evaluation failed: .*non-zero exitCode 1/,
      (ws) => {
        ws.evaluation.commandResults[0]!.exitCode = 1;
        ws.evaluation.passed = false;
      },
    ),
    passCase('extra diagnostic command with exit 0 allowed', (ws) => {
      ws.evaluation.commandResults.push({
        command: ['extra-diag'],
        exitCode: 0,
        evidence: ['ran extra'],
      });
    }),
    failCase(
      'extra diagnostic command non-zero blocks',
      /evaluation failed: .*non-zero exitCode 3/,
      (ws) => {
        ws.evaluation.commandResults.push({
          command: ['extra-diag'],
          exitCode: 3,
          evidence: ['failed'],
        });
        ws.evaluation.passed = false;
      },
    ),
    failCase('commandResults exitCode non-integer', /integer exitCode/, (ws) => {
      (ws.evaluation.commandResults[0] as { exitCode: unknown }).exitCode = 0.5;
    }),
    failCase(
      'unverified non-empty blocks',
      /evaluation failed: .*unverified entries present/,
      (ws) => {
        ws.evaluation.unverified = ['database migration untested'];
        ws.evaluation.passed = false;
      },
    ),
    failCase(
      'unverified non-string element rejected',
      /unverified must be a string array/,
      (ws) => {
        (ws.evaluation.unverified as unknown[]) = [42];
      },
    ),
    ...(
      [
        ['productDepth', 69, 70],
        ['functionality', 79, 80],
        ['visualDesign', 59, 60],
        ['codeQuality', 74, 75],
      ] as const
    ).map(([dim, low, threshold]) =>
      failCase(
        `${dim} below threshold (${low} < ${threshold})`,
        new RegExp(`evaluation failed: ${dim}`),
        (ws) => {
          ws.evaluation.dimensions[dim].score = low;
          ws.evaluation.passed = false;
        },
      ),
    ),
    passCase('all dimension scores equal thresholds pass boundary', (ws) => {
      ws.evaluation.dimensions.productDepth.score = 70;
      ws.evaluation.dimensions.functionality.score = 80;
      ws.evaluation.dimensions.visualDesign.score = 60;
      ws.evaluation.dimensions.codeQuality.score = 75;
    }),
    passCase('visualDesign null allowed when threshold is 0', (ws) => {
      ws.contract.thresholds.visualDesign = 0;
      (ws.evaluation.dimensions.visualDesign as { score: number | null }).score = null;
    }),
    failCase(
      'visualDesign null rejected when threshold > 0',
      /visualDesign\.score must be a number/,
      (ws) => {
        (ws.evaluation.dimensions.visualDesign as { score: number | null }).score = null;
      },
    ),
    failCase(
      'non-visual null rejected even when its threshold is 0',
      /codeQuality\.score must be a number/,
      (ws) => {
        ws.contract.thresholds.codeQuality = 0;
        (ws.evaluation.dimensions.codeQuality as { score: number | null }).score = null;
      },
    ),
    ...[101, -1].map((score) =>
      failCase(
        `dimension score out of range ${score}`,
        /dimensions\..*score must be a number/,
        (ws) => {
          ws.evaluation.dimensions.functionality.score = score;
        },
      ),
    ),
    failCase('dimension evidence empty array', /evidence array/, (ws) => {
      ws.evaluation.dimensions.functionality.evidence = [];
    }),
    failCase('acceptance evidence missing', /non-blank evidence/, (ws) => {
      (ws.evaluation.acceptance[0] as { evidence?: string[] }).evidence = undefined;
    }),
    failCase('commandResult evidence blank string', /evidence/, (ws) => {
      ws.evaluation.commandResults[0]!.evidence = ['  '];
    }),
    failCase(
      'passed true but computedPassed false gives independent mismatch plus failure',
      /passed mismatch/,
      (ws) => {
        ws.evaluation.dimensions.functionality.score = 10;
        ws.evaluation.passed = true;
      },
    ),
    failCase('passed false but computedPassed true gives mismatch', /passed mismatch/, (ws) => {
      ws.evaluation.passed = false;
    }),
  );

  for (const entry of cases) {
    const relDir = `cases/m${caseIndex++}`;
    const ws = setupPair(root, relDir);
    entry.mutate(ws);
    const result = ws.run();
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(
      result.exitCode,
      entry.expectExit,
      `${entry.name}: expected exit ${entry.expectExit}, got ${result.exitCode}\n${output}`,
    );
    assert.match(output, entry.expectPattern, `${entry.name}\n${output}`);
    if (entry.name.startsWith('passed true but computedPassed false')) {
      assert.match(output, /evaluation failed: functionality/);
    }
  }

  // Directory-level failures and multi-pair behavior.
  const emptyDir = join(root, 'cases/empty-dir');
  mkdirSync(emptyDir, { recursive: true });
  writeFileSync(join(emptyDir, 'README.md'), 'notes only\n');
  const emptyResult = runCommand(root, ['node', SCRIPT, relative(root, emptyDir)]);
  assert.equal(emptyResult.exitCode, 1);
  assert.match(emptyResult.stderr, /no \.contract\.json files found/);

  const missingEvalDir = join(root, 'cases/missing-eval');
  mkdirSync(missingEvalDir, { recursive: true });
  writeFileSync(join(missingEvalDir, 'only.contract.json'), JSON.stringify(makeContract()));
  const missingEvalResult = runCommand(root, ['node', SCRIPT, relative(root, missingEvalDir)]);
  assert.equal(missingEvalResult.exitCode, 1);
  assert.match(missingEvalResult.stderr, /missing evaluation/);

  const orphanOnlyDir = join(root, 'cases/orphan-only');
  mkdirSync(orphanOnlyDir, { recursive: true });
  writeFileSync(join(orphanOnlyDir, 'lone.evaluation.json'), JSON.stringify(makeEvaluation()));
  assert.equal(runCommand(root, ['node', SCRIPT, relative(root, orphanOnlyDir)]).exitCode, 1);

  const orphanMixDir = join(root, 'cases/orphan-mix');
  setupPair(root, 'cases/orphan-mix');
  writeFileSync(
    join(orphanMixDir, 'orphan.evaluation.json'),
    readFileSync(join(orphanMixDir, 'sprint.evaluation.json')),
  );
  const orphanMixResult = runCommand(root, ['node', SCRIPT, relative(root, orphanMixDir)]);
  assert.equal(orphanMixResult.exitCode, 1);
  assert.match(orphanMixResult.stderr, /orphan evaluation/);

  const nonexistent = runCommand(root, ['node', SCRIPT, 'cases/does-not-exist-at-all']);
  assert.equal(nonexistent.exitCode, 1);
  assert.match(nonexistent.stderr, /directory does not exist/);

  // Two valid pairs pass; adding a failure in a second pair fails the directory check.
  const multiDir = join(root, 'cases/multi');
  mkdirSync(multiDir, { recursive: true });
  for (const stem of ['one', 'two']) {
    const contractText =
      JSON.stringify({ ...makeContract(), id: `sprint-${stem}` }, null, 2) + '\n';
    writeFileSync(join(multiDir, `${stem}.contract.json`), contractText);
    const ev = { ...makeEvaluation(), contractId: `sprint-${stem}` };
    ev.contractSha256 = createHash('sha256').update(Buffer.from(contractText)).digest('hex');
    writeFileSync(join(multiDir, `${stem}.evaluation.json`), JSON.stringify(ev, null, 2) + '\n');
  }
  assert.equal(runCommand(root, ['node', SCRIPT, relative(root, multiDir)]).exitCode, 0);

  const failEvPath = join(multiDir, 'two.evaluation.json');
  const failEv = JSON.parse(readFileSync(failEvPath, 'utf8'));
  failEv.dimensions.functionality.score = 10;
  failEv.passed = false;
  writeFileSync(failEvPath, JSON.stringify(failEv, null, 2) + '\n');
  const multiFail = runCommand(root, ['node', SCRIPT, relative(root, multiDir)]);
  assert.equal(multiFail.exitCode, 1);
  assert.match(multiFail.stderr, /evaluation failed: functionality/);
});

test('script never executes contract commands and never runs git', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: [ID], installHooks: false });
  const ws = setupPair(root, 'cases/no-spawn');
  const marker = join(root, 'SHOULD_NOT_EXIST');
  ws.contract.commands = [['node', '-e', `require('fs').writeFileSync('${marker}', 'ran')`]];
  ws.evaluation.commandResults = [
    { command: ws.contract.commands[0]!, exitCode: 0, evidence: ['recorded by caller'] },
  ];
  const result = ws.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(existsSync(marker), false);
});

test('add and retire repo/sprint-contract leave hooks/CI untouched and clean up managed files only', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { installHooks: false });
  const hookBefore = readFileSync(join(root, '.githooks/pre-commit'), 'utf8');
  const prePushBefore = readFileSync(join(root, '.githooks/pre-push'), 'utf8');
  const ciBefore = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

  const dry = planAdd(root, { constraints: [ID], installHooks: false });
  assert.deepEqual(dry.requiredPackages, []);
  assert.equal(existsSync(join(root, SCRIPT)), false);

  const added = applyAdd(planAdd(root, { constraints: [ID], installHooks: false }));
  assert.deepEqual(added.audit.summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(readManifest(root).constraints.length, 8);
  assert.equal(readFileSync(join(root, '.githooks/pre-commit'), 'utf8'), hookBefore);
  assert.equal(readFileSync(join(root, '.githooks/pre-push'), 'utf8'), prePushBefore);
  assert.equal(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'), ciBefore);
  assert.equal(runSelftests(root, [ID])[0]?.passed, true);
  assert.equal(runCommand(root, ['node', SCRIPT]).exitCode, 0);

  const retired = applyRetire(planRetire(root, { constraints: [ID] }));
  assert.deepEqual(retired.audit.summary, { errors: 0, warnings: 0, info: 0 });
  assert.equal(existsSync(join(root, SCRIPT)), false);
  assert.equal(existsSync(join(root, '.harness/fixtures/sprint-evidence')), false);
  for (const [path] of SEEDED_FILES) {
    assert.equal(existsSync(join(root, path)), true, `seeded file should remain: ${path}`);
    assert.equal(
      readManifest(root).files.some((f) => f.path === path),
      false,
      `untracked: ${path}`,
    );
  }
  assert.deepEqual(retired.left.map((f) => f.path).sort(), SEEDED_FILES.map(([p]) => p).sort());
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(readFileSync(join(root, '.githooks/pre-commit'), 'utf8'), hookBefore);
  assert.equal(readFileSync(join(root, '.githooks/pre-push'), 'utf8'), prePushBefore);
  assert.equal(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'), ciBefore);

  const soloRoot = makeTypeScriptProject(t);
  initializeProject(soloRoot, { constraints: [ID], installHooks: false });
  applyRetire(planRetire(soloRoot, { constraints: [ID] }));
  assert.equal(readManifest(soloRoot).constraints.length, 0);
  assert.equal(readManifest(soloRoot).hooks, undefined);
  assert.equal(existsSync(join(soloRoot, '.githooks')), false);
  assert.equal(existsSync(join(soloRoot, SCRIPT)), false);
  assert.equal(existsSync(join(soloRoot, 'docs/sprints/README.md')), true);
});
