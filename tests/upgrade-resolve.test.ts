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
