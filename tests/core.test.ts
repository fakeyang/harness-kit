import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandToText } from '../src/core/commands.ts';
import { initializeProject } from '../src/app/init.ts';
import { writeTextFile } from '../src/core/files.ts';
import { stageFile } from '../src/core/stages.ts';
import { applyChangeSet } from '../src/core/change-set.ts';
import { sha256 } from '../src/core/hash.ts';
import { readManifest, readManifestSnapshot, validateManifest } from '../src/core/manifest.ts';
import type { ConstraintStage, PlannedChange } from '../src/core/types.ts';
import { TOOL_VERSION } from '../src/core/types.ts';
import test from 'node:test';
import { PROJECT_ROOT, hasErrorCode, makeTypeScriptProject } from './helpers.ts';

test('apply rejects create, update, and delete through a symlinked parent', (t) => {
  const root = makeTypeScriptProject(t);
  const outside = mkdtempSync(join(tmpdir(), 'harness-kit-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const original = 'outside content\n';
  writeFileSync(join(outside, 'victim.txt'), original);

  try {
    symlinkSync(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      t.skip('directory symlinks are not available');
      return;
    }
    throw error;
  }

  const changes: PlannedChange[] = [
    {
      path: 'linked/created.txt',
      action: 'create',
      ownership: 'managed',
      content: 'must not escape\n',
      reason: 'test symlinked create',
    },
    {
      path: 'linked/victim.txt',
      action: 'update',
      ownership: 'managed',
      expectedHash: sha256(original),
      content: 'must not escape\n',
      reason: 'test symlinked update',
    },
    {
      path: 'linked/victim.txt',
      action: 'delete',
      ownership: 'managed',
      expectedHash: sha256(original),
      reason: 'test symlinked delete',
    },
  ];

  for (const change of changes) {
    assert.throws(
      () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes: [change] }),
      (error: unknown) => hasErrorCode(error, 'path-outside-root'),
    );
  }

  assert.equal(readFileSync(join(outside, 'victim.txt'), 'utf8'), original);
  assert.equal(existsSync(join(outside, 'created.txt')), false);
});

test('apply preflight rejects an invalid later path without applying earlier changes', (t) => {
  const root = makeTypeScriptProject(t);
  const original = 'original\n';
  writeFileSync(join(root, 'first.txt'), original);
  writeFileSync(join(root, 'blocker'), 'not a directory\n');

  const changes: PlannedChange[] = [
    {
      path: 'first.txt',
      action: 'update',
      ownership: 'managed',
      expectedHash: sha256(original),
      content: 'updated\n',
      reason: 'safe earlier update',
    },
    {
      path: 'blocker/child.txt',
      action: 'create',
      ownership: 'managed',
      content: 'invalid\n',
      reason: 'invalid later create',
    },
  ];

  assert.throws(
    () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes }),
    (error: unknown) => hasErrorCode(error, 'path-invalid'),
  );
  assert.equal(readFileSync(join(root, 'first.txt'), 'utf8'), original);
});

test('apply rejects nested planned output paths before writing either file', (t) => {
  const root = makeTypeScriptProject(t);
  const changes: PlannedChange[] = [
    {
      path: 'nested',
      action: 'create',
      ownership: 'managed',
      content: 'file, not a directory\n',
      reason: 'planned parent file',
    },
    {
      path: 'nested/child.txt',
      action: 'create',
      ownership: 'managed',
      content: 'cannot be created below a file\n',
      reason: 'planned child file',
    },
  ];

  assert.throws(
    () => applyChangeSet({ schemaVersion: 1, command: 'upgrade', root, changes }),
    (error: unknown) => hasErrorCode(error, 'change-invalid'),
  );
  assert.equal(existsSync(join(root, 'nested')), false);
});

test('init preflights a dangling manifest symlink before generating files', (t) => {
  const root = makeTypeScriptProject(t);
  mkdirSync(join(root, '.harness'), { recursive: true });

  try {
    symlinkSync('missing-manifest-target', join(root, '.harness', 'manifest.json'), 'file');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      t.skip('file symlinks are not available');
      return;
    }
    throw error;
  }

  assert.throws(
    () => initializeProject(root),
    (error: unknown) => hasErrorCode(error, 'path-invalid'),
  );
  assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
  assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), false);
});

test('manifest rejects empty commands and blank negative expectations', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);

  const emptyCheckCommand = readManifest(root);
  const checkConstraint = emptyCheckCommand.constraints[0];
  assert.ok(checkConstraint);
  checkConstraint.checkCommand = [];
  assert.throws(
    () => validateManifest(emptyCheckCommand),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const emptySelftestCommand = readManifest(root);
  const selftestConstraint = emptySelftestCommand.constraints[0];
  assert.ok(selftestConstraint);
  selftestConstraint.selftest.command = [];
  assert.throws(
    () => validateManifest(emptySelftestCommand),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const blankExpectation = readManifest(root);
  const expectationConstraint = blankExpectation.constraints[0];
  assert.ok(expectationConstraint);
  expectationConstraint.selftest.negativeMustContain = '   ';
  assert.throws(
    () => validateManifest(blankExpectation),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
});

test('commandToText quotes shell-special arguments and leaves plain commands unchanged', () => {
  assert.equal(commandToText(['pnpm', 'exec', 'oxlint', '.']), 'pnpm exec oxlint .');
  assert.equal(
    commandToText(['node', 'check my file.mjs', "it's"]),
    "node 'check my file.mjs' 'it'\\''s'",
  );
});

test('TOOL_VERSION matches package.json version', () => {
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')) as {
    version: string;
  };
  assert.equal(TOOL_VERSION, pkg.version);
});

test('writeTextFile without explicit mode preserves existing executable bit', (t) => {
  const root = makeTypeScriptProject(t);
  writeFileSync(join(root, 'custom-hook.sh'), '#!/bin/sh\necho old\n');
  chmodSync(join(root, 'custom-hook.sh'), 0o755);

  writeTextFile(root, 'custom-hook.sh', '#!/bin/sh\necho new\n');
  assert.equal((statSync(join(root, 'custom-hook.sh')).mode & 0o111) !== 0, true);
  assert.equal(readFileSync(join(root, 'custom-hook.sh'), 'utf8'), '#!/bin/sh\necho new\n');
});

test('validateManifest rejects invalid enums, duplicates, and escaping paths', (t) => {
  const root = makeTypeScriptProject(t);
  initializeProject(root);
  const base = readManifest(root);

  const withStages = structuredClone(base) as unknown as Record<string, unknown>;
  (withStages.constraints as Array<{ stages: string[] }>)[0]?.stages.push('bogus');
  assert.throws(
    () => validateManifest(withStages),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const withCategory = structuredClone(base) as unknown as Record<string, unknown>;
  (withCategory.constraints as Array<{ category: string }>)[0]!.category = 'bogus';
  assert.throws(
    () => validateManifest(withCategory),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const withStack = structuredClone(base) as unknown as Record<string, unknown>;
  (withStack.project as { stack: string }).stack = 'rust';
  assert.throws(
    () => validateManifest(withStack),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const duplicateIds = structuredClone(base);
  duplicateIds.constraints.push({ ...duplicateIds.constraints[0]! });
  assert.throws(
    () => validateManifest(duplicateIds),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const duplicatePaths = structuredClone(base);
  duplicatePaths.files.push({ ...duplicatePaths.files[0]! });
  assert.throws(
    () => validateManifest(duplicatePaths),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const escapingPath = structuredClone(base);
  escapingPath.files[0]!.path = '../outside.txt';
  assert.throws(
    () => validateManifest(escapingPath),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const invalidPendingMerge = structuredClone(base) as unknown as Record<string, unknown>;
  (invalidPendingMerge.files as Array<Record<string, unknown>>)[0]!.pendingMergeTargetSha256 = 123;
  assert.throws(
    () => validateManifest(invalidPendingMerge),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const emptyPendingMerge = structuredClone(base) as unknown as Record<string, unknown>;
  (emptyPendingMerge.files as Array<Record<string, unknown>>)[0]!.pendingMergeTargetSha256 = '';
  assert.throws(
    () => validateManifest(emptyPendingMerge),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const validPendingMerge = structuredClone(base);
  validPendingMerge.files[0]!.pendingMergeTargetSha256 = sha256('target-at-sidecar');
  const roundTripped = validateManifest(JSON.parse(JSON.stringify(validPendingMerge)));
  assert.equal(
    roundTripped.files[0]?.pendingMergeTargetSha256,
    validPendingMerge.files[0]?.pendingMergeTargetSha256,
  );

  const invalidPendingMode = structuredClone(base) as unknown as Record<string, unknown>;
  (invalidPendingMode.constraints as Array<Record<string, unknown>>)[0]!.pendingMode = 'bogus';
  assert.throws(
    () => validateManifest(invalidPendingMode),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const ratchetPendingWithoutExtractor = structuredClone(base) as unknown as Record<
    string,
    unknown
  >;
  const firstPendingConstraint = (
    ratchetPendingWithoutExtractor.constraints as Array<Record<string, unknown>>
  )[0]!;
  firstPendingConstraint.pendingMode = 'ratchet';
  delete firstPendingConstraint.ratchetExtractor;
  assert.throws(
    () => validateManifest(ratchetPendingWithoutExtractor),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );

  const validRatchetPending = structuredClone(base);
  validRatchetPending.constraints[0]!.ratchetExtractor = 'oxlint';
  validRatchetPending.constraints[0]!.pendingMode = 'ratchet';
  assert.equal(validateManifest(validRatchetPending).constraints[0]?.pendingMode, 'ratchet');

  const validPendingMode = structuredClone(base);
  validPendingMode.constraints[0]!.pendingMode = 'enforce';
  const roundTrippedMode = validateManifest(JSON.parse(JSON.stringify(validPendingMode)));
  assert.equal(roundTrippedMode.constraints[0]?.pendingMode, 'enforce');

  assert.throws(
    () => stageFile('bogus' as ConstraintStage),
    (error: unknown) => hasErrorCode(error, 'stage-invalid'),
  );
});

test('applyChangeSet rejects invalid manifests before writing any file or manifest', (t) => {
  const sourceRoot = makeTypeScriptProject(t);
  initializeProject(sourceRoot);
  const base = readManifest(sourceRoot);

  const fileWithStages = structuredClone(base);
  const first = fileWithStages.constraints[0]!;
  first.selftest = { mode: 'file', files: ['package.json'] };
  first.checkCommand = [];
  assert.ok(first.stages.length > 0);

  const duplicateIds = structuredClone(base);
  duplicateIds.constraints.push(structuredClone(duplicateIds.constraints[0]!));

  const stageLessPendingMode = structuredClone(base);
  const last = stageLessPendingMode.constraints[stageLessPendingMode.constraints.length - 1]!;
  last.stages = [];
  last.checkCommand = [];
  last.selftest = { mode: 'file', files: ['package.json'] };
  last.pendingMode = 'report';

  const plannedFile = 'scripts/preflight-should-not-exist.mjs';
  for (const manifest of [fileWithStages, duplicateIds, stageLessPendingMode]) {
    const initRoot = makeTypeScriptProject(t);
    assert.throws(
      () =>
        applyChangeSet({
          schemaVersion: 1,
          command: 'init',
          root: initRoot,
          changes: [
            {
              path: plannedFile,
              action: 'create',
              ownership: 'managed',
              content: 'export {};\n',
              reason: 'must not be written',
            },
          ],
          manifest,
        }),
      (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
    );
    assert.equal(existsSync(join(initRoot, plannedFile)), false);
    assert.equal(existsSync(join(initRoot, '.harness/manifest.json')), false);
    assert.equal(existsSync(join(initRoot, '.harness')), false);
  }

  const upgradeRoot = makeTypeScriptProject(t);
  initializeProject(upgradeRoot);
  const beforeManifestText = readFileSync(join(upgradeRoot, '.harness/manifest.json'), 'utf8');
  const { sha256: expectedManifestHash } = readManifestSnapshot(upgradeRoot);
  assert.throws(
    () =>
      applyChangeSet({
        schemaVersion: 1,
        command: 'upgrade',
        root: upgradeRoot,
        expectedManifestHash,
        changes: [
          {
            path: plannedFile,
            action: 'create',
            ownership: 'managed',
            content: 'export {};\n',
            reason: 'must not be written',
          },
        ],
        manifest: duplicateIds,
      }),
    (error: unknown) => hasErrorCode(error, 'manifest-invalid'),
  );
  assert.equal(existsSync(join(upgradeRoot, plannedFile)), false);
  assert.equal(
    readFileSync(join(upgradeRoot, '.harness/manifest.json'), 'utf8'),
    beforeManifestText,
  );
});
