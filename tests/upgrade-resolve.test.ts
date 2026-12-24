import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../src/app/audit.ts';
import { applyResolve, planResolve } from '../src/app/resolve.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { applyAdd, planAdd } from '../src/app/add.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest } from '../src/core/manifest.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { TOOL_VERSION } from '../src/core/types.ts';
import test from 'node:test';
import { PROJECT_ROOT, hasErrorCode, makeTypeScriptProject } from './helpers.ts';

test('upgrade updates safe files and creates a sidecar for modified files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);

  const oxlint = manifest.files.find((file) => file.path === '.oxlintrc.json');
  const prettier = manifest.files.find((file) => file.path === '.prettierrc.json');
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
  const oxlintChange = plan.changes.find((change) => change.path === '.oxlintrc.json');
  const prettierChange = plan.changes.find((change) => change.path === '.prettierrc.json');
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
  const upgradedOxlint = upgraded.files.find((file) => file.path === '.oxlintrc.json');
  const upgradedPrettier = upgraded.files.find((file) => file.path === '.prettierrc.json');
  assert.equal(upgradedOxlint?.templateVersion, 1);
  assert.equal(upgradedPrettier?.templateVersion, 0);
});

test('upgrade refuses to apply when the manifest changed after planning', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);
  const oxlint = manifest.files.find((file) => file.path === '.oxlintrc.json');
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

test('upgrade refuses a merge when its target changed after planning', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const manifest = readManifest(root);
  const prettier = manifest.files.find((file) => file.path === '.prettierrc.json');
  assert.ok(prettier);

  writeFileSync(join(root, '.prettierrc.json'), 'locally modified content\n');
  prettier.templateVersion = 0;
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  assert.equal(plan.changes.find((change) => change.path === '.prettierrc.json')?.action, 'merge');

  writeFileSync(join(root, '.prettierrc.json'), 'changed again after planning\n');
  assert.throws(
    () => applyUpgrade(plan),
    (error: unknown) => hasErrorCode(error, 'file-modified'),
  );
  assert.equal(
    readFileSync(join(root, '.prettierrc.json'), 'utf8'),
    'changed again after planning\n',
  );
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), false);
});

test('upgrade writes manifest-only updates and reports missing and notify-only files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const metaManifest = readManifest(root);
  metaManifest.generator.version = '0.0.0';
  writeFileSync(
    join(root, '.harness', 'manifest.json'),
    `${JSON.stringify(metaManifest, null, 2)}\n`,
  );

  const metaPlan = planUpgrade(root);
  assert.equal(metaPlan.changes.length, 0);
  assert.equal(metaPlan.manifest?.generator.version, TOOL_VERSION);
  applyUpgrade(metaPlan);
  assert.equal(readManifest(root).generator.version, TOOL_VERSION);

  const noticeRoot = makeTypeScriptProject(t);
  initializeProject(noticeRoot);
  const noticeManifest = readManifest(noticeRoot);
  const tsconfig = noticeManifest.files.find((file) => file.path === 'tsconfig.json');
  assert.ok(tsconfig);
  tsconfig.templateVersion = 0;
  writeFileSync(
    join(noticeRoot, '.harness', 'manifest.json'),
    `${JSON.stringify(noticeManifest, null, 2)}\n`,
  );
  unlinkSync(join(noticeRoot, '.prettierrc.json'));

  const noticePlan = planUpgrade(noticeRoot);
  assert.equal(
    noticePlan.changes.some((change) => change.path === 'tsconfig.json'),
    false,
  );
  assert.equal(
    noticePlan.changes.some((change) => change.path === '.prettierrc.json'),
    false,
  );
  assert.equal(
    noticePlan.notices.some(
      (notice) => notice.kind === 'notify-only' && notice.path === 'tsconfig.json',
    ),
    true,
  );
  assert.equal(
    noticePlan.notices.some(
      (notice) => notice.kind === 'missing-file' && notice.path === '.prettierrc.json',
    ),
    true,
  );

  applyUpgrade(noticePlan);
  assert.equal(existsSync(join(noticeRoot, '.prettierrc.json')), false);
});

test('upgrade defers catalog command changes that cannot be safely wired', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const manifest = readManifest(root);
  const lintConstraint = manifest.constraints.find((c) => c.id === 'ts/lint');
  assert.ok(lintConstraint);
  lintConstraint.checkCommand = ['pnpm', 'exec', 'oxlint', '--quiet', '.'];

  const hookPath = join(root, '.githooks', 'pre-commit');
  const hookContent = readFileSync(hookPath, 'utf8').replace(
    'pnpm exec oxlint .',
    'pnpm exec oxlint --quiet .',
  );
  writeFileSync(hookPath, hookContent);
  const hookEntry = manifest.files.find((file) => file.path === '.githooks/pre-commit');
  assert.ok(hookEntry);
  hookEntry.sha256 = sha256(hookContent);

  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  writeFileSync(
    ciPath,
    readFileSync(ciPath, 'utf8').replace('pnpm exec oxlint .', 'pnpm exec oxlint --quiet .'),
  );
  const ciEntry = manifest.files.find((file) => file.path === '.github/workflows/ci.yml');
  assert.ok(ciEntry);
  ciEntry.templateVersion = 0;

  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  assert.equal(
    plan.changes.find((change) => change.path === '.github/workflows/ci.yml'),
    undefined,
  );
  assert.equal(
    plan.manifest?.files.find((file) => file.path === '.github/workflows/ci.yml')?.templateVersion,
    typescriptAdapter.template('ts/ci')?.version,
  );
  assert.equal(
    plan.notices.some(
      (notice) => notice.kind === 'constraint-update-deferred' && notice.constraintId === 'ts/lint',
    ),
    true,
  );
  assert.deepEqual(plan.manifest?.constraints.find((c) => c.id === 'ts/lint')?.checkCommand, [
    'pnpm',
    'exec',
    'oxlint',
    '--quiet',
    '.',
  ]);

  applyUpgrade(plan);
  const audit = auditProject(root);
  assert.equal(
    audit.findings.some((f) => f.code === 'wiring-not-found'),
    false,
  );
  assert.equal(audit.summary.errors, 0);
});

test('resolve closes the merge loop and cleans up sidecars atomically', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  writeFileSync(join(root, '.prettierrc.json'), 'locally modified\n');
  const manifest = readManifest(root);
  const prettier = manifest.files.find((file) => file.path === '.prettierrc.json');
  assert.ok(prettier);
  prettier.templateVersion = 0;
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  applyUpgrade(planUpgrade(root));
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), true);
  const midAudit = auditProject(root);
  assert.equal(
    midAudit.findings.some((f) => f.code === 'merge-pending' && f.path === '.prettierrc.json'),
    true,
  );
  assert.equal(
    readManifest(root).files.find((f) => f.path === '.prettierrc.json')?.templateVersion,
    0,
  );

  const mergedContent = '{"semi": false, "singleQuote": true}\n';
  writeFileSync(join(root, '.prettierrc.json'), mergedContent);

  const dryRun = planResolve(root);
  assert.equal(dryRun.targets.length, 1);
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), true);

  const applied = applyResolve(dryRun);
  assert.equal(existsSync(join(root, '.prettierrc.json.new')), false);
  assert.equal(readFileSync(join(root, '.prettierrc.json'), 'utf8'), mergedContent);

  const after = readManifest(root).files.find((f) => f.path === '.prettierrc.json');
  assert.equal(after?.sha256, sha256(mergedContent));
  assert.equal(after?.templateVersion, 1);
  assert.equal(applied.audit.summary.errors, 0);
  assert.equal(applied.audit.summary.warnings, 0);

  assert.throws(
    () => planResolve(root, { paths: ['.prettierrc.json'] }),
    (error: unknown) => hasErrorCode(error, 'resolve-invalid'),
  );
  assert.throws(
    () => planResolve(root, { paths: ['unknown.txt'] }),
    (error: unknown) => hasErrorCode(error, 'resolve-invalid'),
  );

  const emptyPlan = planResolve(root);
  const beforeHash = readFileSync(join(root, '.harness', 'manifest.json'), 'utf8');
  applyResolve(emptyPlan);
  assert.equal(readFileSync(join(root, '.harness', 'manifest.json'), 'utf8'), beforeHash);
});

test('resolve keeps baseline hash and templateVersion when target content was never merged', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const ignorePath = join(root, '.prettierignore');
  const manifestBefore = readManifest(root);
  const initialEntry = manifestBefore.files.find((file) => file.path === '.prettierignore');
  assert.ok(initialEntry);
  const baselineHash = initialEntry.sha256;
  const localContent = 'custom ignore content\n';
  writeFileSync(ignorePath, localContent);
  const oldTime = new Date(Date.now() - 60_000);
  utimesSync(ignorePath, oldTime, oldTime);
  initialEntry.templateVersion = 0;
  writeFileSync(
    join(root, '.harness', 'manifest.json'),
    `${JSON.stringify(manifestBefore, null, 2)}\n`,
  );

  applyUpgrade(planUpgrade(root));
  assert.equal(existsSync(`${ignorePath}.new`), true);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.prettierignore')
      ?.pendingMergeTargetSha256,
    sha256(localContent),
  );

  const touched = new Date(Date.now() + 60_000);
  utimesSync(ignorePath, touched, touched);

  const unmerged = planResolve(root);
  assert.deepEqual(
    unmerged.targets.map((target) => target.templateVersion),
    [0],
  );
  assert.equal(unmerged.warnings.length, 1);
  applyResolve(unmerged);
  assert.equal(existsSync(`${ignorePath}.new`), false);
  const afterUnmerged = readManifest(root).files.find((file) => file.path === '.prettierignore');
  assert.equal(afterUnmerged?.templateVersion, 0);
  assert.equal(afterUnmerged?.sha256, baselineHash);
  assert.equal(afterUnmerged?.pendingMergeTargetSha256, undefined);
  assert.equal(readFileSync(ignorePath, 'utf8'), localContent);
  assert.equal(
    auditProject(root).findings.some(
      (finding) =>
        finding.code === 'template-update-available' && finding.path === '.prettierignore',
    ),
    true,
  );

  const retry = planUpgrade(root);
  assert.equal(retry.changes.find((change) => change.path === '.prettierignore')?.action, 'merge');
  applyUpgrade(retry);
  assert.equal(readFileSync(ignorePath, 'utf8'), localContent);
  assert.equal(existsSync(`${ignorePath}.new`), true);

  writeFileSync(ignorePath, readFileSync(`${ignorePath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  assert.equal(existsSync(`${ignorePath}.new`), false);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.prettierignore')?.templateVersion,
    2,
  );
  assert.equal(auditProject(root).summary.warnings, 0);
});

test('resolve recognizes non-identical manual merges by content change even with older mtime', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const ignorePath = join(root, '.prettierignore');
  const localContent = 'custom ignore content\n';
  writeFileSync(ignorePath, localContent);
  const manifest = readManifest(root);
  const entry = manifest.files.find((file) => file.path === '.prettierignore');
  assert.ok(entry);
  entry.templateVersion = 0;
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  applyUpgrade(planUpgrade(root));
  const mergedContent = `${readFileSync(`${ignorePath}.new`, 'utf8')}# local addition after merge\n`;
  writeFileSync(ignorePath, mergedContent);
  const oldTime = new Date(Date.now() - 60_000);
  utimesSync(ignorePath, oldTime, oldTime);

  const resolvedPlan = planResolve(root);
  assert.equal(resolvedPlan.warnings.length, 0);
  assert.equal(
    resolvedPlan.targets[0]?.templateVersion,
    typescriptAdapter.template('ts/prettier-ignore')?.version,
  );
  applyResolve(resolvedPlan);

  const after = readManifest(root).files.find((file) => file.path === '.prettierignore');
  assert.equal(after?.sha256, sha256(mergedContent));
  assert.equal(after?.templateVersion, typescriptAdapter.template('ts/prettier-ignore')?.version);
  assert.equal(after?.pendingMergeTargetSha256, undefined);
  assert.equal(readFileSync(ignorePath, 'utf8'), mergedContent);
  assert.equal(auditProject(root).summary.warnings, 0);
});

test('resolve safely handles legacy sidecars without a recorded target hash', (t) => {
  const makeLegacySidecar = (): { root: string; ignorePath: string; baselineHash: string } => {
    const root = makeTypeScriptProject(t);
    initializeProject(root);
    const ignorePath = join(root, '.prettierignore');
    writeFileSync(ignorePath, 'legacy local content\n');
    const manifest = readManifest(root);
    const entry = manifest.files.find((file) => file.path === '.prettierignore');
    assert.ok(entry);
    entry.templateVersion = 0;
    const baselineHash = entry.sha256;
    writeFileSync(
      join(root, '.harness', 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    applyUpgrade(planUpgrade(root));

    const legacy = readManifest(root);
    const legacyEntry = legacy.files.find((file) => file.path === '.prettierignore');
    assert.ok(legacyEntry);
    delete legacyEntry.pendingMergeTargetSha256;
    writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(legacy, null, 2)}\n`);
    return { root, ignorePath, baselineHash };
  };

  const untouched = makeLegacySidecar();
  const untouchedResolve = planResolve(untouched.root);
  assert.equal(untouchedResolve.targets[0]?.templateVersion, 0);
  assert.equal(untouchedResolve.warnings.length, 1);
  applyResolve(untouchedResolve);
  assert.equal(existsSync(`${untouched.ignorePath}.new`), false);
  assert.equal(readFileSync(untouched.ignorePath, 'utf8'), 'legacy local content\n');
  assert.equal(
    readManifest(untouched.root).files.find((file) => file.path === '.prettierignore')?.sha256,
    untouched.baselineHash,
  );
  assert.equal(
    planUpgrade(untouched.root).changes.find((change) => change.path === '.prettierignore')?.action,
    'merge',
  );

  const copied = makeLegacySidecar();
  const sidecarContent = readFileSync(`${copied.ignorePath}.new`, 'utf8');
  writeFileSync(copied.ignorePath, sidecarContent);
  const copiedResolve = planResolve(copied.root);
  assert.equal(copiedResolve.warnings.length, 0);
  applyResolve(copiedResolve);
  const copiedEntry = readManifest(copied.root).files.find(
    (file) => file.path === '.prettierignore',
  );
  assert.equal(
    copiedEntry?.templateVersion,
    typescriptAdapter.template('ts/prettier-ignore')?.version,
  );
  assert.equal(copiedEntry?.sha256, sha256(sidecarContent));
});

test('upgrade skips a sidecar when local content already matches the new template bytes', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const rendered = typescriptAdapter.template('ts/prettier-ignore')!.render({
    projectName: 'temp-project',
    packageManager: 'pnpm',
  });
  writeFileSync(join(root, '.prettierignore'), rendered);
  const manifest = readManifest(root);
  const entry = manifest.files.find((file) => file.path === '.prettierignore');
  assert.ok(entry);
  entry.templateVersion = 0;
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const plan = planUpgrade(root);
  assert.equal(
    plan.changes.some((change) => change.path === '.prettierignore'),
    false,
  );
  applyUpgrade(plan);
  assert.equal(existsSync(join(root, '.prettierignore.new')), false);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.prettierignore')?.templateVersion,
    2,
  );
});

test('resolve treats a revert to baseline content as unmerged and allows a clean upgrade', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const ignorePath = join(root, '.prettierignore');
  const baselineContent = 'node_modules/\n# baseline v1 ignore\n';
  writeFileSync(ignorePath, baselineContent);
  const manifest = readManifest(root);
  const entry = manifest.files.find((file) => file.path === '.prettierignore');
  assert.ok(entry);
  entry.sha256 = sha256(baselineContent);
  entry.templateVersion = 0;
  const baselineHash = entry.sha256;

  writeFileSync(ignorePath, 'local custom content\n');
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  applyUpgrade(planUpgrade(root));
  assert.equal(existsSync(`${ignorePath}.new`), true);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.prettierignore')
      ?.pendingMergeTargetSha256,
    sha256('local custom content\n'),
  );

  writeFileSync(ignorePath, baselineContent);
  const newerTime = new Date(Date.now() + 60_000);
  utimesSync(ignorePath, newerTime, newerTime);

  const resolvedPlan = planResolve(root);
  assert.equal(resolvedPlan.targets[0]?.templateVersion, 0);
  assert.equal(resolvedPlan.warnings.length, 1);
  assert.match(resolvedPlan.warnings[0] ?? '', /restored to the recorded baseline hash/);
  applyResolve(resolvedPlan);

  assert.equal(existsSync(`${ignorePath}.new`), false);
  assert.equal(readFileSync(ignorePath, 'utf8'), baselineContent);
  const after = readManifest(root).files.find((file) => file.path === '.prettierignore');
  assert.equal(after?.templateVersion, 0);
  assert.equal(after?.sha256, baselineHash);
  assert.equal(after?.pendingMergeTargetSha256, undefined);
  assert.equal(
    auditProject(root).findings.some(
      (finding) =>
        finding.code === 'template-update-available' && finding.path === '.prettierignore',
    ),
    true,
  );

  const retry = planUpgrade(root);
  assert.equal(retry.changes.find((change) => change.path === '.prettierignore')?.action, 'update');
  applyUpgrade(retry);
  assert.equal(existsSync(`${ignorePath}.new`), false);
  assert.equal(
    readManifest(root).files.find((file) => file.path === '.prettierignore')?.templateVersion,
    typescriptAdapter.template('ts/prettier-ignore')?.version,
  );
  assert.equal(auditProject(root).summary.warnings, 0);
});

test('upgrade switches report constraints to enforce and back on clean stage files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { report: ['ts/lint'] });
  assert.equal(readManifest(root).preset, 'custom');

  const initialAudit = auditProject(root);
  assert.equal(initialAudit.summary.errors, 0);
  assert.deepEqual(
    initialAudit.findings.filter((f) => f.code === 'report-mode').map((f) => f.constraintId),
    ['ts/lint'],
  );

  const plan = planUpgrade(root, { enforce: ['ts/lint'] });
  assert.equal(
    plan.changes.some((change) => change.path === '.githooks/pre-commit'),
    true,
  );
  assert.equal(
    plan.changes.some((change) => change.path === '.github/workflows/ci.yml'),
    true,
  );
  assert.equal(
    plan.changes.some((change) => change.path === '.githooks/pre-push'),
    false,
  );
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');

  applyUpgrade(plan);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'enforce');
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(
    readFileSync(join(root, '.githooks/pre-commit'), 'utf8').includes('pnpm exec oxlint . || true'),
    false,
  );
  assert.equal(
    readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').includes(
      'continue-on-error: true',
    ),
    false,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  applyUpgrade(planUpgrade(root, { report: ['ts/lint'] }));
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(
    readFileSync(join(root, '.githooks/pre-commit'), 'utf8').includes('pnpm exec oxlint . || true'),
    true,
  );
  assert.equal(
    auditProject(root).findings.some(
      (f) => f.code === 'report-mode' && f.constraintId === 'ts/lint',
    ),
    true,
  );
});

test('upgrade mode changes validate inputs and defer on manual or missing stage files', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint', 'ts/typecheck'], report: ['ts/lint'] });

  assert.throws(
    () => planUpgrade(root, { enforce: ['ts/lint'], report: ['ts/lint'] }),
    (error: unknown) => hasErrorCode(error, 'invalid-mode-constraint'),
  );
  assert.throws(
    () => planUpgrade(root, { enforce: ['ts/test'] }),
    (error: unknown) => hasErrorCode(error, 'constraint-not-selected'),
  );

  const manifest = readManifest(root);
  const hookEntry = manifest.files.find((file) => file.path === '.githooks/pre-commit');
  assert.ok(hookEntry);
  hookEntry.ownership = 'manual';
  writeFileSync(join(root, '.harness', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const deferred = planUpgrade(root, { enforce: ['ts/lint'] });
  assert.equal(
    deferred.notices.some((notice) => notice.kind === 'mode-change-deferred'),
    true,
  );
  assert.equal(
    deferred.changes.some((change) => change.path === '.github/workflows/ci.yml'),
    false,
  );
  applyUpgrade(deferred);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');
  assert.equal(auditProject(root).summary.errors, 0);

  const cleanRoot = makeTypeScriptProject(t);
  initializeProject(cleanRoot, { constraints: ['ts/lint'], report: ['ts/lint'] });
  unlinkSync(join(cleanRoot, '.github', 'workflows', 'ci.yml'));
  const missingPlan = planUpgrade(cleanRoot, { enforce: ['ts/lint'] });
  assert.equal(
    missingPlan.notices.some((n) => n.kind === 'mode-change-deferred'),
    true,
  );
  applyUpgrade(missingPlan);
  assert.equal(readManifest(cleanRoot).constraints[0]?.mode, 'report');
});

test('upgrade mode sidecars promote through resolve only after content merge', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint'], report: ['ts/lint'] });
  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  const localHook = `${readFileSync(hookPath, 'utf8')}# owner local hook note\n`;
  writeFileSync(hookPath, localHook);

  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  assert.equal(existsSync(`${hookPath}.new`), true);
  assert.equal(existsSync(`${ciPath}.new`), true);
  assert.equal(readFileSync(hookPath, 'utf8'), localHook);
  assert.equal(
    readFileSync(`${hookPath}.new`, 'utf8').includes('pnpm exec oxlint . || true'),
    false,
  );
  assert.equal(readFileSync(`${ciPath}.new`, 'utf8').includes('continue-on-error: true'), false);

  const pendingManifest = readManifest(root).constraints[0];
  assert.equal(pendingManifest?.mode, 'report');
  assert.equal(pendingManifest?.pendingMode, 'enforce');
  assert.equal(auditProject(root).summary.errors, 0);

  // Unmerged resolve drops sidecars and keeps old mode without wiring errors.
  applyResolve(planResolve(root));
  assert.equal(existsSync(`${hookPath}.new`), false);
  assert.equal(existsSync(`${ciPath}.new`), false);
  const afterUnmerged = readManifest(root).constraints[0];
  assert.equal(afterUnmerged?.mode, 'report');
  assert.equal(afterUnmerged?.pendingMode, undefined);
  assert.equal(readFileSync(hookPath, 'utf8'), localHook);
  assert.equal(auditProject(root).summary.errors, 0);

  // Retry with sidecars and merge both stage files, then resolve promotes mode.
  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}# another local edit\n`);
  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  writeFileSync(hookPath, readFileSync(`${hookPath}.new`, 'utf8'));
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  const applied = applyResolve(planResolve(root));
  assert.equal(applied.audit.summary.errors, 0);
  assert.equal(applied.audit.summary.warnings, 0);
  const afterMerged = readManifest(root).constraints[0];
  assert.equal(afterMerged?.mode, 'enforce');
  assert.equal(afterMerged?.pendingMode, undefined);
});

test('audit during pending report mode reports file-modified and merge-pending without report-mode', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint'] });
  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  const localHook = `${readFileSync(hookPath, 'utf8')}\nexport LOCAL_FLAG=1\n`;
  writeFileSync(hookPath, localHook);

  applyUpgrade(planUpgrade(root, { report: ['ts/lint'] }));
  const pending = readManifest(root).constraints.find((c) => c.id === 'ts/lint');
  assert.equal(pending?.mode, 'enforce');
  assert.equal(pending?.pendingMode, 'report');
  assert.equal(existsSync(`${hookPath}.new`), true);

  const midAudit = auditProject(root);
  assert.equal(midAudit.summary.errors, 0);
  assert.equal(
    midAudit.findings.some(
      (f) =>
        f.code === 'file-modified' && f.path === '.githooks/pre-commit' && f.severity === 'warning',
    ),
    true,
  );
  assert.equal(
    midAudit.findings.some(
      (f) =>
        f.code === 'merge-pending' && f.path === '.githooks/pre-commit' && f.severity === 'warning',
    ),
    true,
  );
  assert.equal(
    midAudit.findings.some((f) => f.code === 'report-mode'),
    false,
  );
  assert.equal(
    midAudit.findings.some((f) => f.code === 'wiring-not-found'),
    false,
  );

  writeFileSync(hookPath, `${readFileSync(`${hookPath}.new`, 'utf8')}\nexport LOCAL_FLAG=1\n`);
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));

  const resolved = readManifest(root).constraints.find((c) => c.id === 'ts/lint');
  assert.equal(resolved?.mode, 'report');
  assert.equal(resolved?.pendingMode, undefined);
  const afterAudit = auditProject(root);
  assert.equal(afterAudit.summary.errors, 0);
  assert.equal(
    afterAudit.findings.some((f) => f.code === 'report-mode' && f.constraintId === 'ts/lint'),
    true,
  );
  assert.equal(
    afterAudit.findings.some((f) => f.code === 'file-modified'),
    false,
  );
  assert.equal(
    afterAudit.findings.some((f) => f.code === 'merge-pending'),
    false,
  );
});

test('resolve recomputes preset when pendingMode promotes minimal to report', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  assert.equal(readManifest(root).preset, 'minimal');

  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\nexport LOCAL_FLAG=1\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/lint'] }));
  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(existsSync(`${hookPath}.new`), true);

  writeFileSync(hookPath, `${readFileSync(`${hookPath}.new`, 'utf8')}\nexport LOCAL_FLAG=1\n`);
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  const plan = planResolve(root);
  assert.equal(plan.manifest.preset, 'custom');
  applyResolve(plan);

  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');
});

test('resolve recomputes preset when pendingMode promotes report back to enforce', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { report: ['ts/lint'] });
  assert.equal(readManifest(root).preset, 'custom');

  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\nexport LOCAL_FLAG=1\n`);
  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  assert.equal(readManifest(root).preset, 'custom');
  assert.equal(existsSync(`${hookPath}.new`), true);

  writeFileSync(hookPath, `${readFileSync(`${hookPath}.new`, 'utf8')}\nexport LOCAL_FLAG=1\n`);
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));

  assert.equal(readManifest(root).preset, 'minimal');
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'enforce');
  assert.equal(auditProject(root).summary.errors, 0);
});

test('partial cross-stage sidecar resolution defers promotion until all stages wire new mode', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/lint'], report: ['ts/lint'] });
  const hookPath = join(root, '.githooks', 'pre-commit');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');
  writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}# local\n`);

  applyUpgrade(planUpgrade(root, { enforce: ['ts/lint'] }));
  writeFileSync(hookPath, readFileSync(`${hookPath}.new`, 'utf8'));
  applyResolve(planResolve(root, { paths: ['.githooks/pre-commit'] }));

  const mid = readManifest(root).constraints[0];
  assert.equal(mid?.mode, 'report');
  assert.equal(mid?.pendingMode, 'enforce');
  assert.equal(existsSync(`${ciPath}.new`), true);

  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  const done = readManifest(root).constraints[0];
  assert.equal(done?.mode, 'enforce');
  assert.equal(done?.pendingMode, undefined);
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('later mode switch does not revert partially merged pendingMode stage wiring', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck', 'ts/test'] });
  const prePushPath = join(root, '.githooks', 'pre-push');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(prePushPath, `${readFileSync(prePushPath, 'utf8')}# local edit\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/typecheck'] }));
  assert.equal(existsSync(`${prePushPath}.new`), true);
  assert.equal(existsSync(`${ciPath}.new`), true);
  assert.equal(
    readManifest(root).constraints.find((c) => c.id === 'ts/typecheck')?.mode,
    'enforce',
  );
  assert.equal(
    readManifest(root).constraints.find((c) => c.id === 'ts/typecheck')?.pendingMode,
    'report',
  );

  writeFileSync(prePushPath, `${readFileSync(`${prePushPath}.new`, 'utf8')}# local edit\n`);
  applyResolve(planResolve(root, { paths: ['.githooks/pre-push'] }));
  assert.equal(existsSync(`${prePushPath}.new`), false);
  assert.equal(existsSync(`${ciPath}.new`), true);
  assert.equal(readFileSync(prePushPath, 'utf8').includes('tsc --noEmit || true'), true);

  applyUpgrade(planUpgrade(root, { report: ['ts/test'] }));
  const prePushAfterSwitch = readFileSync(prePushPath, 'utf8');
  assert.equal(prePushAfterSwitch.includes('tsc --noEmit || true'), true);
  assert.equal(prePushAfterSwitch.includes('vitest run || true'), true);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/test')?.mode, 'report');
  assert.equal(
    readManifest(root).constraints.find((c) => c.id === 'ts/typecheck')?.pendingMode,
    'report',
  );

  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  const afterResolve = readManifest(root);
  const typecheck = afterResolve.constraints.find((c) => c.id === 'ts/typecheck');
  const testConstraint = afterResolve.constraints.find((c) => c.id === 'ts/test');
  assert.equal(typecheck?.mode, 'report');
  assert.equal(typecheck?.pendingMode, undefined);
  assert.equal(testConstraint?.mode, 'report');
  assert.equal(testConstraint?.pendingMode, undefined);
  assert.equal(readFileSync(prePushPath, 'utf8').includes('tsc --noEmit || true'), true);
  const auditAfterResolve = auditProject(root);
  assert.equal(auditAfterResolve.summary.errors, 0, JSON.stringify(auditAfterResolve.findings));
  assert.equal(
    auditAfterResolve.findings.every((finding) => finding.code === 'report-mode'),
    true,
    JSON.stringify(auditAfterResolve.findings),
  );

  applyUpgrade(planUpgrade(root, { enforce: ['ts/typecheck', 'ts/test'] }));
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });
});

test('mode sidecar rendering preserves pre-existing pendingMode wiring of non-requesting constraints', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck', 'ts/test'] });
  const prePushPath = join(root, '.githooks', 'pre-push');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(prePushPath, `${readFileSync(prePushPath, 'utf8')}# local\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/typecheck'] }));
  writeFileSync(prePushPath, readFileSync(`${prePushPath}.new`, 'utf8'));
  applyResolve(planResolve(root, { paths: ['.githooks/pre-push'] }));
  assert.equal(existsSync(`${ciPath}.new`), true);

  writeFileSync(prePushPath, `${readFileSync(prePushPath, 'utf8')}# another local edit\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/test'] }));
  assert.equal(existsSync(`${prePushPath}.new`), true);
  const sidecar = readFileSync(`${prePushPath}.new`, 'utf8');
  assert.equal(sidecar.includes('tsc --noEmit || true'), true);
  assert.equal(sidecar.includes('vitest run || true'), true);

  writeFileSync(prePushPath, sidecar);
  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  assert.deepEqual(
    readManifest(root).constraints.map((c) => `${c.id}:${c.mode}:${String(c.pendingMode)}`),
    ['ts/typecheck:report:undefined', 'ts/test:report:undefined'],
  );
  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
});

test('add preserves pendingMode wiring on an already-merged stage file with no sidecar of its own', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints: ['ts/typecheck'] });
  const prePushPath = join(root, '.githooks', 'pre-push');
  const ciPath = join(root, '.github', 'workflows', 'ci.yml');

  writeFileSync(prePushPath, `${readFileSync(prePushPath, 'utf8')}# local\n`);
  applyUpgrade(planUpgrade(root, { report: ['ts/typecheck'] }));
  writeFileSync(prePushPath, readFileSync(`${prePushPath}.new`, 'utf8'));
  applyResolve(planResolve(root, { paths: ['.githooks/pre-push'] }));
  assert.equal(existsSync(`${prePushPath}.new`), false);
  assert.equal(existsSync(`${ciPath}.new`), true);

  applyAdd(planAdd(root, { constraints: ['ts/test'], installHooks: false }));
  assert.equal(existsSync(`${prePushPath}.new`), false);
  const prePushContent = readFileSync(prePushPath, 'utf8');
  assert.equal(prePushContent.includes('tsc --noEmit || true'), true);
  assert.equal(prePushContent.includes('vitest run\n'), true);
  assert.equal(
    readManifest(root).constraints.find((c) => c.id === 'ts/typecheck')?.pendingMode,
    'report',
  );

  writeFileSync(ciPath, readFileSync(`${ciPath}.new`, 'utf8'));
  applyResolve(planResolve(root));
  const typecheck = readManifest(root).constraints.find((c) => c.id === 'ts/typecheck');
  assert.equal(typecheck?.mode, 'report');
  assert.equal(typecheck?.pendingMode, undefined);
  const audit = auditProject(root);
  assert.equal(audit.summary.errors, 0, JSON.stringify(audit.findings));
});

function runUpgradeCli(root: string, args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(PROJECT_ROOT, 'src', 'cli', 'main.ts'), 'upgrade', '--root', root, '--json', ...args],
    { encoding: 'utf8' },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

test('upgrade --apply exits non-zero on post-apply audit errors including no-op and ratchet states', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const cleanNoop = runUpgradeCli(root, ['--apply']);
  assert.equal(cleanNoop.status, 0, cleanNoop.stderr);
  const cleanNoopJson = JSON.parse(cleanNoop.stdout) as {
    applied: { applied: string[]; audit: { summary: { errors: number } } } | null;
  };
  assert.notEqual(cleanNoopJson.applied, null);
  assert.deepEqual(cleanNoopJson.applied?.applied, []);
  assert.equal(cleanNoopJson.applied?.audit.summary.errors, 0);

  const ratchetApply = runUpgradeCli(root, ['--ratchet', 'ts/lint', '--apply']);
  assert.equal(ratchetApply.status, 1, ratchetApply.stderr || ratchetApply.stdout);
  const ratchetJson = JSON.parse(ratchetApply.stdout) as {
    applied: {
      audit: {
        summary: { errors: number };
        findings: Array<{ severity: string; code: string }>;
      };
    } | null;
  };
  assert.notEqual(ratchetJson.applied, null);
  assert.ok((ratchetJson.applied?.audit.summary.errors ?? 0) > 0);
  const errorCodes = (ratchetJson.applied?.audit.findings ?? [])
    .filter((f) => f.severity === 'error')
    .map((f) => f.code);
  assert.ok(errorCodes.length > 0);
  assert.ok(
    errorCodes.every((code) => code === 'baseline-missing'),
    `expected only baseline-missing errors, got: ${errorCodes.join(', ')}`,
  );

  const dryRun = runUpgradeCli(root, []);
  assert.equal(dryRun.status, 0, dryRun.stderr);

  const noopRatchet = runUpgradeCli(root, ['--apply']);
  assert.equal(noopRatchet.status, 1, noopRatchet.stderr);
  const noopRatchetJson = JSON.parse(noopRatchet.stdout) as {
    applied: { applied: string[]; audit: { summary: { errors: number } } } | null;
  };
  assert.deepEqual(noopRatchetJson.applied?.applied, []);
  assert.ok((noopRatchetJson.applied?.audit.summary.errors ?? 0) > 0);

  const enforceApply = runUpgradeCli(root, ['--enforce', 'ts/lint', '--apply']);
  assert.equal(enforceApply.status, 0, enforceApply.stderr || enforceApply.stdout);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'enforce');
});

test('upgrade --apply exits 0 on report-mode warnings and prints audit summary in text output', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root, { report: ['ts/lint'] });

  const result = spawnSync(
    process.execPath,
    [join(PROJECT_ROOT, 'src', 'cli', 'main.ts'), 'upgrade', '--root', root, '--apply'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Audit after upgrade: 0 error\(s\), [1-9]\d* warning\(s\)/);
});
