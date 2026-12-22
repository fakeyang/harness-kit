import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../src/app/audit.ts';
import { applyResolve, planResolve } from '../src/app/resolve.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest } from '../src/core/manifest.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { TOOL_VERSION } from '../src/core/types.ts';
import test from 'node:test';
import { hasErrorCode, makeTypeScriptProject } from './helpers.ts';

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
    3,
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
