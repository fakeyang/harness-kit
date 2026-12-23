import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProject } from '../src/app/inspect.ts';
import { readManifest } from '../src/core/manifest.ts';
import { TOOL_NAME, TOOL_VERSION } from '../src/core/types.ts';
import test from 'node:test';
import { PROJECT_ROOT, makeTypeScriptProject } from './helpers.ts';

test('packed CLI installs offline and runs from node_modules/.bin', (t) => {
  const packDir = mkdtempSync(join(tmpdir(), 'harness-kit-pack-'));
  const consumer = mkdtempSync(join(tmpdir(), 'harness-kit-consumer-'));
  t.after(() => {
    rmSync(packDir, { recursive: true, force: true });
    rmSync(consumer, { recursive: true, force: true });
  });

  const packStdout = execFileSync('npm', ['pack', '--pack-destination', packDir, '--silent'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  }).trim();
  const tarballName = packStdout.split('\n').filter(Boolean).at(-1);
  assert.ok(tarballName);

  execFileSync('npm', ['init', '-y'], { cwd: consumer, stdio: 'ignore' });
  execFileSync(
    'npm',
    ['install', '--offline', '--no-audit', '--no-fund', join(packDir, tarballName)],
    { cwd: consumer, stdio: 'pipe' },
  );

  const bin = join(
    consumer,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'harness-kit.cmd' : 'harness-kit',
  );
  assert.equal(existsSync(bin), true);
  assert.equal(
    existsSync(join(consumer, 'node_modules', 'harness-kit', 'skills', 'harness-kit', 'SKILL.md')),
    true,
  );

  const versionOutput = execFileSync(bin, ['--version'], {
    cwd: consumer,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }).trim();
  assert.equal(versionOutput, `${TOOL_NAME} ${TOOL_VERSION}`);

  const target = makeTypeScriptProject(t);
  const inspectOutput = execFileSync(bin, ['inspect', '--root', target, '--json'], {
    cwd: consumer,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const inspected = JSON.parse(inspectOutput) as ReturnType<typeof inspectProject>;
  assert.equal(inspected.project.name, 'temp-project');
  assert.equal(inspected.adapter?.id, 'typescript-node');
});

test('built local checkout installs globally into a prefix and exposes harness-kit', (t) => {
  execFileSync('npm', ['run', 'build', '--silent'], { cwd: PROJECT_ROOT, stdio: 'ignore' });

  const base = mkdtempSync(join(tmpdir(), 'harness-kit-global-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const checkout = join(base, 'checkout');
  const prefix = join(base, 'prefix');
  mkdirSync(checkout, { recursive: true });
  for (const entry of ['package.json', 'dist', 'skills']) {
    cpSync(join(PROJECT_ROOT, entry), join(checkout, entry), { recursive: true });
  }

  execFileSync(
    'npm',
    ['install', '-g', '--offline', '--no-audit', '--no-fund', '--prefix', prefix, checkout],
    { cwd: checkout, stdio: 'pipe' },
  );

  const bin = join(prefix, 'bin', process.platform === 'win32' ? 'harness-kit.cmd' : 'harness-kit');
  assert.equal(existsSync(bin), true);
  const output = execFileSync(bin, ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }).trim();
  assert.equal(output, `${TOOL_NAME} ${TOOL_VERSION}`);
});

test('CLI parses selection, adopt, and upgrade selftest flags with validation', (t) => {
  const cli = join(PROJECT_ROOT, 'src', 'cli', 'main.ts');
  const root = makeTypeScriptProject(t);
  const env = { ...process.env, NO_COLOR: '1' };

  const planOut = execFileSync(
    process.execPath,
    [
      cli,
      'plan',
      '--root',
      root,
      '--constraints',
      'ts/lint,ts/typecheck',
      '--report=ts/lint',
      '--json',
    ],
    { encoding: 'utf8', env },
  );
  const planJson = JSON.parse(planOut) as {
    preset: string;
    constraints: Array<{ id: string; mode: string }>;
  };
  assert.equal(planJson.preset, 'custom');
  assert.deepEqual(
    planJson.constraints.map((c) => `${c.id}:${c.mode}`),
    ['ts/lint:report', 'ts/typecheck:enforce'],
  );

  execFileSync(
    process.execPath,
    [cli, 'init', '--root', root, '--constraints', 'ts/typecheck', '--no-hooks'],
    {
      encoding: 'utf8',
      env,
    },
  );
  assert.equal(readManifest(root).constraints.length, 1);

  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, 'upgrade', '--root', root, '--selftest'], {
        encoding: 'utf8',
        env,
        stdio: 'pipe',
      }),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes('--selftest requires --apply'),
  );
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, 'plan', '--root', root, '--adopt'], {
        encoding: 'utf8',
        env,
        stdio: 'pipe',
      }),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes('only valid with init'),
  );
});

test('CLI supports add, retire, and filtered selftest flags with validation', (t) => {
  const cli = join(PROJECT_ROOT, 'src', 'cli', 'main.ts');
  const root = makeTypeScriptProject(t);
  const env = { ...process.env, NO_COLOR: '1' };
  const runCli = (args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    });

  runCli(['init', '--root', root, '--constraints', 'ts/typecheck', '--no-hooks']);
  const addOut = JSON.parse(
    runCli(['add', '--root', root, '--constraints', 'ts/lint', '--apply', '--json']),
  ) as {
    applied: { manifestPath?: string };
    plan: { added: string[] };
  };
  assert.deepEqual(addOut.plan.added, ['ts/lint']);
  assert.equal(readManifest(root).constraints.length, 2);

  const retireDry = JSON.parse(
    runCli(['retire', '--root', root, '--constraints', 'ts/lint', '--json']),
  ) as {
    applied: unknown;
    plan: { retired: string[] };
  };
  assert.equal(retireDry.applied, null);
  assert.deepEqual(retireDry.plan.retired, ['ts/lint']);
  assert.equal(readManifest(root).constraints.length, 2);

  runCli(['retire', '--root', root, '--constraints', 'ts/lint', '--apply']);
  assert.deepEqual(
    readManifest(root).constraints.map((c) => c.id),
    ['ts/typecheck'],
  );

  assert.throws(
    () => runCli(['add', '--root', root, '--constraints', 'ts/lint', '--selftest']),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes('--selftest requires --apply'),
  );
  assert.throws(
    () => runCli(['retire', '--root', root]),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes('constraint-selection-required'),
  );
  assert.throws(
    () => runCli(['plan', '--root', root, '--apply']),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes('--apply is only valid with'),
  );

  assert.throws(
    () => runCli(['init', '--root', root, '--enforce', 'ts/lint']),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes(
        '--enforce is only valid with upgrade',
      ),
  );
  assert.throws(
    () => runCli(['upgrade', '--root', root, '--enforce', 'ts/lint', '--report', 'ts/lint']),
    (error: unknown) =>
      String((error as { stderr?: string }).stderr ?? '').includes(
        'must not specify the same constraint id',
      ),
  );
});

test('CLI upgrade switches report constraints to enforce and closes audit warnings', (t) => {
  const cli = join(PROJECT_ROOT, 'src', 'cli', 'main.ts');
  const root = makeTypeScriptProject(t);
  const env = { ...process.env, NO_COLOR: '1' };
  const runCli = (args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    });

  runCli([
    'init',
    '--root',
    root,
    '--constraints',
    'ts/lint,ts/typecheck',
    '--report',
    'ts/lint',
    '--no-hooks',
  ]);
  assert.equal(readManifest(root).preset, 'custom');

  const dry = JSON.parse(runCli(['upgrade', '--root', root, '--enforce', 'ts/lint', '--json'])) as {
    applied: unknown;
  };
  assert.equal(dry.applied, null);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'report');

  runCli(['upgrade', '--root', root, '--enforce', 'ts/lint', '--apply']);
  assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'enforce');

  const auditOut = JSON.parse(runCli(['audit', '--root', root, '--json'])) as {
    summary: { errors: number; warnings: number };
  };
  assert.deepEqual(auditOut.summary, { errors: 0, warnings: 0, info: 0 });
});
