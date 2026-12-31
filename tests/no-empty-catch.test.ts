import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { auditProject } from '../src/app/audit.ts';
import { initializeProject } from '../src/app/init.ts';
import { applyUpgrade, planUpgrade } from '../src/app/upgrade.ts';
import { runCommand } from '../src/core/commands.ts';
import { sha256 } from '../src/core/hash.ts';
import { manifestText, readManifest } from '../src/core/manifest.ts';
import { PROJECT_ROOT, makeTypeScriptProject } from './helpers.ts';

const ID = 'ts/no-empty-catch';
const SCRIPT_PATH = 'scripts/check-no-empty-catch.mjs';
const UNKNOWN_CAST_SCRIPT = 'scripts/check-no-unknown-cast.mjs';
const GOOD_FIXTURE = '.harness/fixtures/no-empty-catch/good.ts';
const BAD_FIXTURE = '.harness/fixtures/no-empty-catch/bad.ts';
const GOOD_UNKNOWN_CAST_FIXTURE = '.harness/fixtures/no-unknown-cast/good.ts';
const MESSAGE = 'empty catch block. Handle the error or explain why it is safe to ignore.';
const FIXTURE_TYPESCRIPT = join(
  PROJECT_ROOT,
  'fixtures',
  'ts-minimal',
  'node_modules',
  'typescript',
);

function makeRealScriptProject(t: TestContext, constraints: string[]): string | undefined {
  if (!existsSync(join(FIXTURE_TYPESCRIPT, 'package.json'))) {
    t.skip('fixture typescript@6.0.3 is not installed');
    return undefined;
  }
  const root = makeTypeScriptProject(t);
  initializeProject(root, { constraints, installHooks: false });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  try {
    symlinkSync(FIXTURE_TYPESCRIPT, join(root, 'node_modules', 'typescript'), 'dir');
  } catch {
    t.skip('cannot link fixture typescript into temporary project');
    return undefined;
  }
  return root;
}

function catchLocations(source: string): Array<{ line: number; column: number }> {
  return source
    .split('\n')
    .flatMap((lineText, index) =>
      lineText.includes('catch')
        ? [{ line: index + 1, column: lineText.indexOf('catch') + 1 }]
        : [],
    );
}

test('ts/no-empty-catch metadata and related template versions stay consistent', () => {
  const facts = {
    root: '/virtual/project',
    name: 'virtual-project',
    stack: 'typescript-node' as const,
    packageManager: 'pnpm' as const,
    hasPackageJson: true,
    hasTsconfig: false,
    hasGit: false,
    existingFiles: [],
    ciFiles: [],
  };
  const def = typescriptAdapter.catalogConstraints(facts).find((c) => c.id === ID);
  assert.ok(def);
  assert.deepEqual(def.checkCommand, ['node', SCRIPT_PATH]);
  assert.equal(def.mode, 'enforce');
  assert.deepEqual(def.stages, ['pre-commit', 'ci']);
  assert.equal(def.ratchetExtractor, 'no-empty-catch');
  assert.equal(def.remediation, 'Handle the error, log it, or record why it is safe to ignore.');
  assert.deepEqual(def.selftest, {
    mode: 'fixture',
    command: ['node', SCRIPT_PATH],
    positiveArgs: [GOOD_FIXTURE],
    negativeArgs: [BAD_FIXTURE],
    negativeMustContain: 'empty catch block',
  });
  assert.deepEqual(def.packages, ['typescript@^6.0.3']);

  const plan = typescriptAdapter.buildPlan(facts, { constraints: [ID] });
  const scriptSpec = plan.files.find((file) => file.path === SCRIPT_PATH);
  assert.equal(scriptSpec?.ownership, 'managed');
  assert.equal(scriptSpec?.mode, 0o755);

  const expectedVersions: Record<string, number> = {
    'ts/no-empty-catch': 2,
    'ts/no-empty-catch-good': 2,
    'ts/no-empty-catch-bad': 2,
    'ts/no-unknown-cast': 2,
    'ts/no-unknown-cast-good': 3,
    'ts/no-unknown-cast-bad': 2,
    'ts/ratchet-wrapper': 3,
  };
  for (const [templateId, version] of Object.entries(expectedVersions)) {
    assert.equal(typescriptAdapter.template(templateId)?.version, version, templateId);
  }
});

test('real TS6 script rejects empty catch blocks with unchanged message and exact positions', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const source = [
    "try { throw new Error('a'); } catch (err) {}",
    '',
    "try { throw new Error('b'); } catch {}",
  ].join('\n');
  writeFileSync(join(root, 'src', 'cases.ts'), source);

  const result = runCommand(root, ['node', SCRIPT_PATH, 'src/cases.ts']);
  const locations = catchLocations(source);
  assert.equal(locations.length, 2);
  assert.equal(result.exitCode, 1);
  assert.equal(
    result.stderr,
    locations.map((loc) => `src/cases.ts:${loc.line}:${loc.column}: ${MESSAGE}`).join('\n') + '\n',
  );
});

test('real TS6 script rejects empty or star-only comments inside catch blocks', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const snippets = [
    '} catch (err) {\n  //\n}',
    '} catch {\n  //   \n}',
    '} catch (err) {/**/}',
    '} catch { /*   */ }',
    '} catch {\n  /**\n   *\n   */\n}',
    '} catch {\n  /* * */\n}',
    '} catch (err) {\n  /*\n   *   \n   */\n}',
    '} catch {\n  // *\n}',
    '} catch (err) {\n  // ***\n}',
  ];
  const source = snippets.map((body) => `try { throw new Error('x'); ${body}`).join('\n');
  writeFileSync(join(root, 'src', 'empty-comments.ts'), source);

  const result = runCommand(root, ['node', SCRIPT_PATH, 'src/empty-comments.ts']);
  const expected = source
    .split('\n')
    .flatMap((lineText, index) =>
      lineText.includes('catch')
        ? [`src/empty-comments.ts:${index + 1}:${lineText.indexOf('catch') + 1}: ${MESSAGE}`]
        : [],
    );
  assert.equal(expected.length, snippets.length);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr.trim().split('\n').length, snippets.length);
  assert.equal(result.stderr, `${expected.join('\n')}\n`);
});

test('real TS6 script accepts explanatory line and block comments inside catch blocks', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const source = [
    '} catch (err) { // 中文原因：可选配置缺失时使用默认值\n}',
    '} catch { // Optional capability is unavailable in this environment.\n}',
    '} catch (err) { /* 有意忽略：可选配置 */ }',
    '} catch {\n  /**\n   * Ignore missing optional configuration:\n   * defaults are applied by the caller.\n   */\n}',
    '} catch { /* keep // marker and { brace text */ }',
    '} catch {\n  //\n  // Actual explanation after an empty comment line.\n}',
    '} catch { // 5 * 3 scaling factor is intentional\n}',
  ]
    .map((body) => `try { throw new Error('x'); ${body}`)
    .join('\n');
  writeFileSync(join(root, 'src', 'explained.ts'), source);

  const result = runCommand(root, ['node', SCRIPT_PATH, 'src/explained.ts']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
});

test('real TS6 script ignores comments outside the catch block braces', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const source = [
    '// Explanation before try does not belong to the block.',
    'try {',
    '  /* Explanation inside try block. */',
    "  throw new Error('x');",
    '} /* Between blocks. */ catch (err) {} // Trailing after block.',
    '/* Leading comment on the clause itself. */',
    'catch {}',
  ].join('\n');
  writeFileSync(join(root, 'src', 'outside.ts'), source);

  const result = runCommand(root, ['node', SCRIPT_PATH, 'src/outside.ts']);
  const expected = [
    `src/outside.ts:5:${source.split('\n')[4]!.indexOf('catch') + 1}: ${MESSAGE}`,
    'src/outside.ts:7:1: ' + MESSAGE,
  ];
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, `${expected.join('\n')}\n`);
});

test('real TS6 script reports only the uncommented catch in a mixed file via default src scan', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const source = [
    "try { throw new Error('1'); } catch { // First optional step uses a default.\n}",
    "try { throw new Error('2'); } catch { /* Second optional step has a default. */ }",
    "try { throw new Error('3'); } catch (err) {\n  // Third optional step falls back.\n}",
    "try { throw new Error('4'); } catch (err) {\n  //   \n}",
  ].join('\n');
  writeFileSync(join(root, 'src', 'mixed.ts'), source);

  const result = runCommand(root, ['node', SCRIPT_PATH]);
  const lines = source.split('\n');
  const emptyCatchLine = lines.findIndex((line) => line.includes("Error('4')")) + 1;
  const column = lines[emptyCatchLine - 1]!.indexOf('catch') + 1;
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, `src/mixed.ts:${emptyCatchLine}:${column}: ${MESSAGE}\n`);
});

test('rendered catch fixtures pass and fail for the intended reasons and parse with TS6', (t) => {
  const root = makeRealScriptProject(t, [ID, 'ts/no-unknown-cast']);
  if (root === undefined) return;

  const positive = runCommand(root, ['node', SCRIPT_PATH, GOOD_FIXTURE]);
  assert.equal(positive.exitCode, 0, positive.stderr);

  const negative = runCommand(root, ['node', SCRIPT_PATH, BAD_FIXTURE]);
  assert.equal(negative.exitCode, 1);
  assert.match(negative.stderr, /empty catch block/);
  const badLines = readFileSync(join(root, BAD_FIXTURE), 'utf8').split('\n');
  const expectedBad = badLines.flatMap((line, index) =>
    line.includes('catch')
      ? [`${BAD_FIXTURE}:${index + 1}:${line.indexOf('catch') + 1}: ${MESSAGE}`]
      : [],
  );
  assert.equal(expectedBad.length, 2);
  assert.equal(negative.stderr, `${expectedBad.join('\n')}\n`);

  const unknownPositive = runCommand(root, [
    'node',
    UNKNOWN_CAST_SCRIPT,
    GOOD_UNKNOWN_CAST_FIXTURE,
  ]);
  assert.equal(unknownPositive.exitCode, 0, unknownPositive.stderr);

  const ts6 = createRequire(join(root, 'package.json'))('typescript') as {
    version: string;
    ScriptTarget: { Latest: number };
    createSourceFile(
      fileName: string,
      text: string,
      languageVersion: number,
      setParentNodes?: boolean,
    ): { parseDiagnostics?: readonly unknown[] };
  };
  assert.match(ts6.version, /^6\./);
  for (const fixture of [GOOD_FIXTURE, GOOD_UNKNOWN_CAST_FIXTURE]) {
    const sourceFile = ts6.createSourceFile(
      fixture,
      readFileSync(join(root, fixture), 'utf8'),
      ts6.ScriptTarget.Latest,
      true,
    );
    assert.deepEqual(sourceFile.parseDiagnostics ?? [], [], fixture);
  }
});

test('clean templateVersion 1 script upgrades to v2 and audits cleanly', (t) => {
  const root = makeRealScriptProject(t, [ID]);
  if (root === undefined) return;
  const scriptPath = join(root, SCRIPT_PATH);
  const currentScript = readFileSync(scriptPath, 'utf8');
  const manifest = readManifest(root);
  const entry = manifest.files.find((file) => file.path === SCRIPT_PATH);
  assert.ok(entry);

  const legacyScript = '#!/usr/bin/env node\n// legacy v1 script bytes\n';
  writeFileSync(scriptPath, legacyScript);
  entry.templateVersion = 1;
  entry.sha256 = sha256(legacyScript);
  writeFileSync(join(root, '.harness', 'manifest.json'), manifestText(manifest));

  const plan = planUpgrade(root);
  assert.equal(plan.changes.find((change) => change.path === SCRIPT_PATH)?.action, 'update');
  assert.equal(plan.manifest?.files.find((file) => file.path === SCRIPT_PATH)?.templateVersion, 2);

  applyUpgrade(plan);
  assert.equal(readFileSync(scriptPath, 'utf8'), currentScript);
  assert.notEqual(statSync(scriptPath).mode & 0o111, 0);
  assert.equal(
    readManifest(root).files.find((file) => file.path === SCRIPT_PATH)?.templateVersion,
    2,
  );
  assert.deepEqual(auditProject(root).summary, { errors: 0, warnings: 0, info: 0 });

  writeFileSync(
    join(root, 'src', 'explained.ts'),
    "try { throw new Error('x'); } catch (err) { // Intentionally ignored.\n}\n",
  );
  const after = runCommand(root, ['node', SCRIPT_PATH, 'src/explained.ts']);
  assert.equal(after.exitCode, 0, after.stderr);
});
