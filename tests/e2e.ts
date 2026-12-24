import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { manifestText, readManifest, validateManifest } from '../src/core/manifest.ts';
import type { AuditReport, SelftestResult } from '../src/core/types.ts';

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI_PATH = join(PROJECT_ROOT, 'dist', 'cli', 'main.js');
const FIXTURE_ROOT = join(PROJECT_ROOT, 'fixtures', 'ts-minimal');

interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function run(
  command: string[],
  cwd: string,
  timeoutMs = 180_000,
  env?: NodeJS.ProcessEnv,
): RunResult {
  const result = spawnSync(command[0] ?? '', command.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    ...(env === undefined ? {} : { env }),
  });
  return {
    exitCode: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function runOk(
  command: string[],
  cwd: string,
  timeoutMs?: number,
  env?: NodeJS.ProcessEnv,
): RunResult {
  const result = run(command, cwd, timeoutMs, env);
  assert.equal(
    result.exitCode,
    0,
    `Command failed: ${command.join(' ')}\n(exit ${result.exitCode})\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
  );
  return result;
}

function cliJson<T>(args: string[], cwd: string, env?: NodeJS.ProcessEnv): T {
  const result = runOk([process.execPath, CLI_PATH, ...args, '--json'], cwd, 120_000, env);
  return JSON.parse(result.stdout) as T;
}

function makeCleanProject(t: TestContext, name: string, packageManagerField?: string): string {
  const root = mkdtempSync(join(tmpdir(), `harness-kit-e2e-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify(
      {
        name: `harness-e2e-${name}`,
        private: true,
        type: 'module',
        ...(packageManagerField === undefined ? {} : { packageManager: packageManagerField }),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(root, '.gitignore'), 'node_modules\ndist\ncoverage\n');
  writeFileSync(
    join(root, 'src', 'index.ts'),
    readFileSync(join(FIXTURE_ROOT, 'src', 'index.ts'), 'utf8'),
  );
  writeFileSync(
    join(root, 'src', 'index.test.ts'),
    readFileSync(join(FIXTURE_ROOT, 'src', 'index.test.ts'), 'utf8'),
  );
  return root;
}

function assertCleanAudit(root: string, env?: NodeJS.ProcessEnv): void {
  const report = cliJson<AuditReport>(['audit', '--root', root], root, env);
  assert.equal(report.summary.errors, 0, JSON.stringify(report.findings, null, 2));
  assert.equal(report.summary.warnings, 0, JSON.stringify(report.findings, null, 2));
}

function assertAllSelftestsPass(
  root: string,
  expectedCount: number,
  allowedModes: readonly string[] = ['fixture'],
  env?: NodeJS.ProcessEnv,
): void {
  const results = cliJson<SelftestResult[]>(['selftest', '--root', root], root, env);
  const failed = results.filter((result) => !result.passed);
  assert.equal(results.length, expectedCount);
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
  assert.equal(
    results.every((result) => allowedModes.includes(result.mode)),
    true,
    `expected selftest modes in ${allowedModes.join(', ')}`,
  );
}

test(
  'committed ts-minimal fixture passes real audit, selftest, and project checks',
  { timeout: 300_000 },
  () => {
    runOk(['pnpm', 'install', '--frozen-lockfile'], FIXTURE_ROOT);
    assertCleanAudit(FIXTURE_ROOT);
    assertAllSelftestsPass(FIXTURE_ROOT, 7);

    for (const constraint of readManifest(FIXTURE_ROOT).constraints) {
      const result = run(constraint.checkCommand, FIXTURE_ROOT, 120_000);
      assert.equal(
        result.exitCode,
        0,
        `Project check failed for ${constraint.id}: ${constraint.checkCommand.join(' ')}\n${result.stdout}\n${result.stderr}`,
      );
    }
  },
);

for (const scenario of [
  { name: 'pnpm', packageManagerField: 'pnpm@12.6.0', installArgs: ['add', '-D'] },
  {
    name: 'npm',
    packageManagerField: 'npm@10.9.2',
    installArgs: ['install', '--save-dev', '--no-audit', '--no-fund'],
  },
]) {
  test(
    `fresh ${scenario.name} project: git init -> init -> install -> selftest -> project checks/hooks -> audit`,
    { timeout: 420_000 },
    (t) => {
      const root = makeCleanProject(t, scenario.name, scenario.packageManagerField);
      runOk(['git', 'init', '-q'], root);

      const initResult = runOk(
        [process.execPath, CLI_PATH, 'init', '--root', root, '--json'],
        root,
        120_000,
      );
      const parsedInit = JSON.parse(initResult.stdout) as {
        hooks: { installed: boolean };
        installCommand: string;
        requiredPackages: string[];
      };
      assert.equal(parsedInit.hooks.installed, true);

      const packageManagerBin = scenario.name === 'npm' ? 'npm' : 'pnpm';
      const installCommand = [
        packageManagerBin,
        ...scenario.installArgs,
        ...parsedInit.requiredPackages,
      ];
      runOk(installCommand, root, 300_000);

      const typescriptPkg = JSON.parse(
        readFileSync(join(root, 'node_modules', 'typescript', 'package.json'), 'utf8'),
      ) as { version: string };
      assert.equal(
        typescriptPkg.version.startsWith('6.'),
        true,
        `expected TS 6, got ${typescriptPkg.version}`,
      );

      assertAllSelftestsPass(root, 7);

      for (const constraint of readManifest(root).constraints) {
        const result = run(constraint.checkCommand, root, 120_000);
        assert.equal(
          result.exitCode,
          0,
          `Project check failed for ${constraint.id}: ${constraint.checkCommand.join(' ')}\n${result.stdout}\n${result.stderr}`,
        );
      }

      const preCommit = run([join(root, '.githooks', 'pre-commit')], root, 120_000);
      assert.equal(
        preCommit.exitCode,
        0,
        `pre-commit failed:\n${preCommit.stdout}\n${preCommit.stderr}`,
      );
      const prePush = run([join(root, '.githooks', 'pre-push')], root, 120_000);
      assert.equal(prePush.exitCode, 0, `pre-push failed:\n${prePush.stdout}\n${prePush.stderr}`);

      const hooksPath = runOk(['git', 'config', '--get', 'core.hooksPath'], root).stdout.trim();
      assert.equal(hooksPath, '.githooks');
      if (scenario.name === 'npm') {
        const manifest = readManifest(root);
        for (const constraint of manifest.constraints) {
          if (constraint.checkCommand[0] === 'npx') {
            assert.equal(constraint.checkCommand[1], '--no-install');
          }
        }
      }
      assertCleanAudit(root);
    },
  );
}

for (const scenario of [
  {
    name: 'yarn',
    packageManagerField: 'yarn@4.19.0',
    bootstrapPkg: '@yarnpkg/cli-dist@4.19.0',
    addArgs: ['yarn', 'add', '-D'],
    frozenInstall: ['yarn', 'install', '--immutable'],
    lockFile: 'yarn.lock',
  },
  {
    name: 'bun',
    packageManagerField: 'bun@1.5.0',
    bootstrapPkg: 'bun@1.5.0',
    addArgs: ['bun', 'add', '-d'],
    frozenInstall: ['bun', 'install', '--frozen-lockfile'],
    lockFile: 'bun.lock',
  },
]) {
  test(
    `fresh ${scenario.name} project: bootstrap PM -> init subset -> real install -> selftest/hooks/audit`,
    { timeout: 420_000 },
    (t) => {
      const toolsDir = mkdtempSync(join(tmpdir(), `harness-kit-pmbin-${scenario.name}-`));
      t.after(() => rmSync(toolsDir, { recursive: true, force: true }));
      runOk(
        [
          'npm',
          'install',
          '--prefix',
          toolsDir,
          '--no-save',
          '--no-audit',
          '--no-fund',
          scenario.bootstrapPkg,
        ],
        PROJECT_ROOT,
        300_000,
      );
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${join(toolsDir, 'node_modules', '.bin')}${delimiter}${process.env.PATH ?? ''}`,
      };

      const root = makeCleanProject(t, scenario.name, scenario.packageManagerField);
      rmSync(join(root, 'src', 'index.test.ts'));
      if (scenario.name === 'yarn') {
        writeFileSync(
          join(root, '.gitignore'),
          'node_modules\ndist\ncoverage\n.yarn/*\n!.yarn/patches\n!.yarn/plugins\n!.yarn/releases\n!.yarn/sdks\n!.yarn/versions\n',
        );
        writeFileSync(join(root, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
      } else {
        writeFileSync(join(root, '.gitignore'), 'node_modules\ndist\ncoverage\n');
      }
      runOk(['git', 'init', '-q'], root);

      const subset =
        scenario.name === 'yarn' ? 'ts/lint,ts/format,ts/typecheck' : 'ts/lint,ts/typecheck';
      const init = cliJson<{ requiredPackages: string[]; installCommand: string | null }>(
        ['init', '--root', root, '--constraints', subset, '--json'],
        root,
        env,
      );
      assert.equal(readManifest(root).project.packageManager, scenario.name);
      assert.equal(typeof init.installCommand, 'string');

      runOk([...scenario.addArgs, ...init.requiredPackages], root, 300_000, env);
      assert.ok(
        existsSync(join(root, scenario.lockFile)),
        `expected ${scenario.lockFile} to exist`,
      );
      runOk(scenario.frozenInstall, root, 300_000, env);

      const manifest = readManifest(root);
      for (const constraint of manifest.constraints) {
        if (scenario.name === 'yarn') {
          assert.equal(constraint.checkCommand[0], 'yarn');
        } else {
          assert.deepEqual(constraint.checkCommand.slice(0, 2), ['bunx', '--no-install']);
          assert.equal(typeof constraint.checkCommand[2], 'string');
        }
      }

      const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
      if (scenario.name === 'yarn') {
        assert.equal(ci.includes('- run: yarn install --immutable\n'), true);
        assert.equal(ci.includes('corepack enable\n'), true);
      } else {
        assert.equal(ci.includes('uses: oven-sh/setup-bun@v2\n'), true);
        assert.equal(ci.includes('- run: bun install --frozen-lockfile\n'), true);
      }

      if (scenario.name === 'yarn') {
        mkdirSync(join(root, '.yarn', 'releases'), { recursive: true });
        mkdirSync(join(root, '.yarn', 'sdks'), { recursive: true });
        writeFileSync(
          join(root, '.yarn', 'releases', 'yarn-4.19.0.cjs'),
          'var bundled={a:1,b:2};debugger;\nmodule.exports=bundled\n',
        );
        writeFileSync(
          join(root, '.yarn', 'sdks', 'typescript.js'),
          'var sdk={x:1,y:2};\ndebugger;\nmodule.exports=sdk\n',
        );
        for (const constraint of manifest.constraints) {
          const check = run(constraint.checkCommand, root, 120_000, env);
          assert.equal(
            check.exitCode,
            0,
            `Yarn project check failed (expected .yarn ignored): ${constraint.id}\n${check.stdout}\n${check.stderr}`,
          );
        }
      }

      assertAllSelftestsPass(root, scenario.name === 'yarn' ? 3 : 2, ['fixture'], env);
      assertCleanAudit(root, env);

      const preCommitPath = join(root, '.githooks', 'pre-commit');
      const prePushPath = join(root, '.githooks', 'pre-push');
      const preCommitOk = run([preCommitPath], root, 120_000, env);
      assert.equal(preCommitOk.exitCode, 0, preCommitOk.stdout + preCommitOk.stderr);
      const prePushOk = run([prePushPath], root, 120_000, env);
      assert.equal(prePushOk.exitCode, 0, prePushOk.stdout + prePushOk.stderr);

      const badFile = join(root, 'src', 'hook-bad.ts');
      writeFileSync(badFile, 'debugger;\nexport const bad = 1;\n');
      const blockedCommit = run([preCommitPath], root, 120_000, env);
      assert.notEqual(blockedCommit.exitCode, 0);
      assert.equal(
        `${blockedCommit.stdout}\n${blockedCommit.stderr}`.includes('debugger'),
        true,
        `expected real oxlint debugger diagnostic, got:\n${blockedCommit.stdout}\n${blockedCommit.stderr}`,
      );
      rmSync(badFile);
      assert.equal(run([preCommitPath], root, 120_000, env).exitCode, 0);
      assertCleanAudit(root, env);
    },
  );
}

test(
  'fresh --no-ci pnpm project: omits ci.yml, runs selftests and blocking local hooks, audits clean',
  { timeout: 420_000 },
  (t) => {
    const root = makeCleanProject(t, 'no-ci', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    const initResult = runOk(
      [process.execPath, CLI_PATH, 'init', '--no-ci', '--root', root, '--json'],
      root,
      120_000,
    );
    const parsedInit = JSON.parse(initResult.stdout) as { requiredPackages: string[] };
    assert.equal(existsSync(join(root, '.github', 'workflows', 'ci.yml')), false);
    assert.equal(existsSync(join(root, '.githooks', 'pre-commit')), true);
    assert.equal(existsSync(join(root, '.githooks', 'pre-push')), true);

    runOk(['pnpm', 'add', '-D', ...parsedInit.requiredPackages], root, 300_000);

    const manifest = readManifest(root);
    assert.equal(
      manifest.files.some((file) => file.path === '.github/workflows/ci.yml'),
      false,
    );
    assert.equal(
      manifest.constraints.some((constraint) => constraint.stages.includes('ci')),
      false,
    );
    assert.deepEqual(
      manifest.constraints.find((constraint) => constraint.id === 'ts/coverage')?.stages,
      [],
    );

    assertAllSelftestsPass(root, 7);
    assertCleanAudit(root);

    const preCommitPath = join(root, '.githooks', 'pre-commit');
    const prePushPath = join(root, '.githooks', 'pre-push');
    assert.equal(run([preCommitPath], root, 120_000).exitCode, 0);
    assert.equal(run([prePushPath], root, 120_000).exitCode, 0);

    const badFile = join(root, 'src', 'no-ci-bad.ts');
    writeFileSync(badFile, 'debugger;\nexport const bad = 1;\n');
    const blocked = run([preCommitPath], root, 120_000);
    assert.notEqual(blocked.exitCode, 0);
    assert.equal(
      `${blocked.stdout}\n${blocked.stderr}`.includes('debugger'),
      true,
      `expected oxlint debugger diagnostic:\n${blocked.stdout}\n${blocked.stderr}`,
    );
    rmSync(badFile);
    assert.equal(run([preCommitPath], root, 120_000).exitCode, 0);
    assertCleanAudit(root);
  },
);

test(
  'fresh pnpm subset project selftests only the selected constraints',
  { timeout: 240_000 },
  (t) => {
    const root = makeCleanProject(t, 'subset', 'pnpm@12.6.0');
    const constraints = ['ts/typecheck', 'ts/no-empty-catch'];

    runOk(
      [
        process.execPath,
        CLI_PATH,
        'init',
        '--root',
        root,
        '--constraints',
        constraints.join(','),
        '--no-hooks',
      ],
      root,
    );
    const plan = readManifest(root);
    assert.deepEqual(
      plan.constraints.map((constraint) => constraint.id),
      constraints,
    );

    runOk(['pnpm', 'add', '-D', 'typescript@^6.0.3', '@types/node'], root, 300_000);
    assert.equal(existsSync(join(root, 'vitest.config.ts')), false);
    assert.equal(existsSync(join(root, '.oxlintrc.json')), false);
    const preCommit = readFileSync(join(root, '.githooks', 'pre-commit'), 'utf8');
    assert.equal(preCommit.includes('check-no-empty-catch.mjs'), true);
    assert.equal(preCommit.includes('oxlint'), false);

    assertAllSelftestsPass(root, 2);
    assertCleanAudit(root);
  },
);

test(
  'ts/no-unknown-cast: real selftest, clean project checks, pre-push blocking, and report softening',
  { timeout: 240_000 },
  (t) => {
    const root = makeCleanProject(t, 'no-unknown-cast', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    const init = cliJson<{
      requiredPackages: string[];
    }>(['init', '--root', root, '--constraints', 'ts/no-unknown-cast,ts/lint,ts/format'], root);
    assert.equal(readManifest(root).preset, 'custom');
    assert.deepEqual([...init.requiredPackages].sort(), [
      'oxlint',
      'prettier',
      'typescript@^6.0.3',
    ]);

    runOk(['pnpm', 'add', '-D', ...init.requiredPackages], root, 300_000);
    assertAllSelftestsPass(root, 3);

    for (const constraint of readManifest(root).constraints) {
      const result = run(constraint.checkCommand, root, 120_000);
      assert.equal(
        result.exitCode,
        0,
        `Project check failed for ${constraint.id}: ${constraint.checkCommand.join(' ')}\n${result.stdout}\n${result.stderr}`,
      );
    }

    const prePushPath = join(root, '.githooks', 'pre-push');
    const prePushText = readFileSync(prePushPath, 'utf8');
    assert.equal(prePushText.includes('node scripts/check-no-unknown-cast.mjs'), true);
    assert.equal(prePushText.includes('oxlint'), false);
    assert.equal(run([prePushPath], root).exitCode, 0);
    assertCleanAudit(root);

    const badPath = join(root, 'src', 'bad-cast.ts');
    writeFileSync(badPath, "export const bad = '1' as unknown as number;\n");
    const directBad = run(['node', 'scripts/check-no-unknown-cast.mjs'], root);
    assert.equal(directBad.exitCode, 1);
    assert.equal(`${directBad.stdout}\n${directBad.stderr}`.includes('as unknown cast'), true);
    assert.equal(run([prePushPath], root).exitCode, 1);

    rmSync(badPath);
    assert.equal(run([prePushPath], root).exitCode, 0);

    const parenPath = join(root, 'src', 'bad-paren.ts');
    const anglePath = join(root, 'src', 'bad-angle.ts');
    writeFileSync(parenPath, "export const bad = '1' as (unknown);\n");
    writeFileSync(anglePath, "export const bad = <unknown>'1';\n");
    const bypassRun = run(['node', 'scripts/check-no-unknown-cast.mjs'], root);
    assert.equal(bypassRun.exitCode, 1);
    const bypassOut = `${bypassRun.stdout}\n${bypassRun.stderr}`;
    assert.equal(bypassOut.includes('bad-paren.ts'), true, bypassOut);
    assert.equal(bypassOut.includes('bad-angle.ts'), true, bypassOut);
    assert.equal(bypassOut.includes('as unknown cast'), true, bypassOut);
    assert.equal(run([prePushPath], root).exitCode, 1);
    rmSync(parenPath);
    rmSync(anglePath);
    assert.equal(run([prePushPath], root).exitCode, 0);

    cliJson(['upgrade', '--root', root, '--report', 'ts/no-unknown-cast', '--apply'], root);
    writeFileSync(badPath, "export const bad = '1' as unknown as number;\n");
    assert.equal(run([prePushPath], root).exitCode, 0);
    const reportAudit = cliJson<AuditReport>(['audit', '--root', root], root);
    assert.equal(reportAudit.summary.errors, 0);
    assert.equal(
      reportAudit.findings.some(
        (f) => f.code === 'report-mode' && f.constraintId === 'ts/no-unknown-cast',
      ),
      true,
    );
    rmSync(badPath);
  },
);

test(
  'ts/architecture: real AST selftest, ratchet baseline, new-violation blocking, and mode switches',
  { timeout: 300_000 },
  (t) => {
    const root = makeCleanProject(t, 'architecture', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);
    rmSync(join(root, 'src', 'index.test.ts'));
    mkdirSync(join(root, 'src', 'core'), { recursive: true });
    mkdirSync(join(root, 'src', 'app'), { recursive: true });
    writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export const appValue = 1;\n');
    const legacyPath = join(root, 'src', 'core', 'legacy.ts');
    writeFileSync(
      legacyPath,
      "import { appValue } from '../app/index.ts';\nexport const coreValue = appValue;\n",
    );

    const init = cliJson<{ requiredPackages: string[] }>(
      [
        'init',
        '--root',
        root,
        '--constraints',
        'ts/architecture,ts/typecheck',
        '--ratchet',
        'ts/architecture',
      ],
      root,
    );
    runOk(['pnpm', 'add', '-D', ...init.requiredPackages], root, 300_000);
    assertAllSelftestsPass(root, 2);

    const badFixture = run(
      [
        'node',
        'scripts/check-architecture.mjs',
        '--config',
        '.harness/fixtures/architecture/fixture.json',
        '.harness/fixtures/architecture/bad/src',
      ],
      root,
    );
    assert.equal(badFixture.exitCode, 1);
    assert.equal(badFixture.stderr.includes('architecture rule "core-is-independent"'), true);
    assert.equal(badFixture.stderr.match(/architecture rule/g)?.length, 7);
    assert.equal(
      badFixture.stderr
        .trim()
        .split('\n')
        .every((line) =>
          line.includes('forbids .harness/fixtures/architecture/bad/src/app/index.ts'),
        ),
      true,
    );

    const prePushPath = join(root, '.githooks', 'pre-push');
    assert.notEqual(run([prePushPath], root).exitCode, 0);
    cliJson(['baseline', '--root', root, '--apply'], root);
    assertCleanAudit(root);
    const allowed = run([prePushPath], root);
    assert.equal(allowed.exitCode, 0, `${allowed.stdout}\n${allowed.stderr}`);

    const extraPath = join(root, 'src', 'core', 'new.ts');
    writeFileSync(extraPath, "import '../app/index.ts';\n");
    const blocked = run([prePushPath], root);
    assert.notEqual(blocked.exitCode, 0);
    assert.equal(`${blocked.stdout}\n${blocked.stderr}`.includes('new violation'), true);
    rmSync(extraPath);
    assert.equal(run([prePushPath], root).exitCode, 0);

    writeFileSync(legacyPath, 'export const coreValue = 1;\n');
    cliJson(['baseline', '--root', root, '--apply'], root);
    writeFileSync(
      legacyPath,
      "import { appValue } from '../app/index.ts';\nexport const coreValue = appValue;\n",
    );
    assert.notEqual(run([prePushPath], root).exitCode, 0);

    cliJson(['upgrade', '--root', root, '--report', 'ts/architecture', '--apply'], root);
    assert.equal(run([prePushPath], root).exitCode, 0);
    const reportAudit = cliJson<AuditReport>(['audit', '--root', root], root);
    assert.equal(
      reportAudit.findings.some(
        (finding) => finding.code === 'report-mode' && finding.constraintId === 'ts/architecture',
      ),
      true,
    );

    cliJson(['upgrade', '--root', root, '--enforce', 'ts/architecture', '--apply'], root);
    assert.notEqual(run([prePushPath], root).exitCode, 0);
    writeFileSync(legacyPath, 'export const coreValue = 1;\n');
    assert.equal(run([prePushPath], root).exitCode, 0);
    assertCleanAudit(root);
  },
);

test(
  'ts/no-explicit-any: real Oxlint selftest, ratchet baseline, and report/enforce switches',
  { timeout: 240_000 },
  (t) => {
    const root = makeCleanProject(t, 'no-explicit-any', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);
    const legacyPath = join(root, 'src', 'legacy-any.ts');
    writeFileSync(legacyPath, 'export const legacyValue: any = 1;\n');

    const init = cliJson<{ requiredPackages: string[] }>(
      [
        'init',
        '--root',
        root,
        '--constraints',
        'ts/no-explicit-any',
        '--ratchet',
        'ts/no-explicit-any',
      ],
      root,
    );
    assert.deepEqual(init.requiredPackages, ['oxlint']);
    runOk(['pnpm', 'add', '-D', ...init.requiredPackages], root, 300_000);
    assertAllSelftestsPass(root, 1);
    assert.equal(existsSync(join(root, '.oxlintrc.json')), false);

    const preCommitPath = join(root, '.githooks', 'pre-commit');
    assert.notEqual(run([preCommitPath], root).exitCode, 0);
    cliJson(['baseline', '--root', root, '--apply'], root);
    assertCleanAudit(root);
    const allowed = run([preCommitPath], root);
    assert.equal(allowed.exitCode, 0, `${allowed.stdout}\n${allowed.stderr}`);

    const extraPath = join(root, 'src', 'new-any.ts');
    writeFileSync(extraPath, 'export function identity(value: any): any {\n  return value;\n}\n');
    const blocked = run([preCommitPath], root);
    assert.notEqual(blocked.exitCode, 0);
    assert.equal(`${blocked.stdout}\n${blocked.stderr}`.includes('new violation'), true);

    cliJson(['upgrade', '--root', root, '--report', 'ts/no-explicit-any', '--apply'], root);
    assert.equal(run([preCommitPath], root).exitCode, 0);
    const reportAudit = cliJson<AuditReport>(['audit', '--root', root], root);
    assert.equal(
      reportAudit.findings.some(
        (finding) =>
          finding.code === 'report-mode' && finding.constraintId === 'ts/no-explicit-any',
      ),
      true,
    );

    writeFileSync(legacyPath, 'export const legacyValue: unknown = 1;\n');
    cliJson(['upgrade', '--root', root, '--enforce', 'ts/no-explicit-any', '--apply'], root);
    assert.notEqual(run([preCommitPath], root).exitCode, 0);
    rmSync(extraPath);
    assert.equal(run([preCommitPath], root).exitCode, 0);
    assertCleanAudit(root);
  },
);

test(
  'fresh pnpm project: init subset -> add coverage -> install missing -> selftest -> retire coverage',
  { timeout: 420_000 },
  (t) => {
    const root = makeCleanProject(t, 'add-retire', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    runOk(
      [
        process.execPath,
        CLI_PATH,
        'init',
        '--root',
        root,
        '--constraints',
        'ts/typecheck,ts/test',
        '--json',
      ],
      root,
    );

    const initialPackages = ['typescript@^6.0.3', '@types/node', 'vitest'];
    runOk(['pnpm', 'add', '-D', ...initialPackages], root, 300_000);
    assertAllSelftestsPass(root, 2);

    const dryAdd = cliJson<{
      plan: { added: string[]; missingPackages: string[]; installCommand: string | null };
      applied: null;
    }>(['add', '--root', root, '--constraints', 'ts/coverage', '--json'], root);
    assert.deepEqual(dryAdd.plan.added, ['ts/coverage']);
    assert.deepEqual(dryAdd.plan.missingPackages, ['@vitest/coverage-v8']);
    assert.equal(dryAdd.applied, null);
    assert.equal(existsSync(join(root, '.harness', 'fixtures', 'coverage-gate', 'good.ts')), false);

    const appliedAdd = cliJson<{
      applied: { audit: AuditReport };
      plan: { installCommand: string | null };
    }>(['add', '--root', root, '--constraints', 'ts/coverage', '--apply', '--json'], root);
    assert.equal(appliedAdd.applied.audit.summary.errors, 0);
    assert.equal(existsSync(join(root, '.harness', 'fixtures', 'coverage-gate', 'good.ts')), true);
    assert.deepEqual(
      readManifest(root).constraints.map((c) => c.id),
      ['ts/typecheck', 'ts/test', 'ts/coverage'],
    );

    const installCmd = appliedAdd.plan.installCommand;
    assert.ok(installCmd);
    runOk(installCmd.split(' '), root, 300_000);
    assertAllSelftestsPass(root, 3);
    assertCleanAudit(root);

    const ciAfterAdd = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.equal(ciAfterAdd.includes('--coverage'), true);
    assert.equal(ciAfterAdd.includes('tsc --noEmit'), true);

    const dryRetire = cliJson<{
      plan: { removedPackages: string[]; removed: string[]; left: Array<{ path: string }> };
      applied: null;
    }>(['retire', '--root', root, '--constraints', 'ts/coverage', '--json'], root);
    assert.equal(dryRetire.applied, null);
    assert.deepEqual(dryRetire.plan.removedPackages, ['@vitest/coverage-v8']);
    assert.equal(dryRetire.plan.removed.includes('vitest.config.ts'), false);
    assert.equal(existsSync(join(root, '.harness', 'fixtures', 'coverage-gate', 'good.ts')), true);

    const appliedRetire = cliJson<{
      applied: { audit: AuditReport; removed: string[] };
      selftest: SelftestResult[] | null;
    }>(
      ['retire', '--root', root, '--constraints', 'ts/coverage', '--apply', '--selftest', '--json'],
      root,
    );
    assert.equal(
      appliedRetire.applied.audit.summary.errors,
      0,
      JSON.stringify(appliedRetire.applied.audit.findings),
    );
    assert.equal(
      appliedRetire.applied.audit.summary.warnings,
      0,
      JSON.stringify(appliedRetire.applied.audit.findings),
    );
    assert.equal(existsSync(join(root, '.harness', 'fixtures', 'coverage-gate')), false);
    assert.equal(existsSync(join(root, 'vitest.config.ts')), true);
    assert.deepEqual(
      readManifest(root).constraints.map((c) => c.id),
      ['ts/typecheck', 'ts/test'],
    );
    assert.equal(appliedRetire.selftest?.length, 2);
    assert.equal(
      appliedRetire.selftest?.every((result) => result.passed),
      true,
    );

    const ciAfterRetire = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.equal(ciAfterRetire.includes('--coverage'), false);
    assert.equal(ciAfterRetire.includes('tsc --noEmit'), true);
    assertCleanAudit(root);

    const filteredSelftest = cliJson<SelftestResult[]>(
      ['selftest', '--root', root, '--constraints', 'ts/typecheck', '--json'],
      root,
    );
    assert.equal(filteredSelftest.length, 1);
    assert.equal(filteredSelftest[0]?.constraintId, 'ts/typecheck');
    assert.equal(filteredSelftest[0]?.passed, true);
  },
);

test(
  'report rollout closes the loop: init --report -> non-blocking hook -> upgrade --enforce -> blocking hook',
  { timeout: 240_000 },
  (t) => {
    const root = makeCleanProject(t, 'report-to-enforce', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    runOk(
      [
        process.execPath,
        CLI_PATH,
        'init',
        '--root',
        root,
        '--constraints',
        'ts/lint',
        '--report',
        'ts/lint',
        '--json',
      ],
      root,
    );
    runOk(['pnpm', 'add', '-D', 'oxlint'], root, 300_000);

    const reportAudit = cliJson<AuditReport>(['audit', '--root', root], root);
    assert.equal(reportAudit.summary.errors, 0, JSON.stringify(reportAudit.findings));
    assert.equal(
      reportAudit.findings.some(
        (finding) => finding.code === 'report-mode' && finding.constraintId === 'ts/lint',
      ),
      true,
    );

    const hookPath = join(root, '.githooks', 'pre-commit');
    const badFile = join(root, 'src', 'lint-error.ts');
    writeFileSync(badFile, 'debugger;\nexport const bad = 1;\n');

    const reportHook = run([hookPath], root, 120_000);
    assert.equal(
      reportHook.exitCode,
      0,
      `report-mode hook should not block:\n${reportHook.stderr}`,
    );

    const drySwitch = cliJson<{
      plan: { changes: Array<{ path: string }> };
      applied: null;
    }>(['upgrade', '--root', root, '--enforce', 'ts/lint'], root);
    assert.equal(drySwitch.applied, null);
    assert.equal(
      drySwitch.plan.changes.some((change) => change.path === '.githooks/pre-commit'),
      true,
    );

    const appliedSwitch = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(['upgrade', '--root', root, '--enforce', 'ts/lint', '--apply'], root);
    assert.equal(appliedSwitch.applied !== null, true);
    assert.equal(appliedSwitch.applied?.audit.summary.errors, 0);
    assert.equal(readManifest(root).constraints.find((c) => c.id === 'ts/lint')?.mode, 'enforce');
    assertCleanAudit(root);

    const enforceHook = run([hookPath], root, 120_000);
    assert.equal(
      enforceHook.exitCode !== 0,
      true,
      `enforce-mode hook should block debugger statement:\n${enforceHook.stdout}\n${enforceHook.stderr}`,
    );

    rmSync(badFile);
    const cleanHook = run([hookPath], root, 120_000);
    assert.equal(cleanHook.exitCode, 0, `clean hook should pass:\n${cleanHook.stdout}`);
    assertCleanAudit(root);
  },
);

test(
  'governance preset: init --preset governance -> selftest -> hook blocks bad AGENTS.md -> retire/add',
  { timeout: 180_000 },
  (t) => {
    const root = makeCleanProject(t, 'governance', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    const init = cliJson<{
      constraints: string[];
      installCommand: string | null;
      hooks: { installed: boolean };
    }>(['init', '--root', root, '--preset', 'governance'], root);
    assert.equal(readManifest(root).preset, 'governance');
    assert.deepEqual(init.constraints, [
      'repo/agents-md',
      'repo/pr-template',
      'repo/issue-templates',
      'repo/dependabot',
    ]);
    assert.equal(init.installCommand, null);
    assert.equal(init.hooks.installed, true);

    assertAllSelftestsPass(root, 4, ['fixture', 'file']);
    assertCleanAudit(root);

    const prePushPath = join(root, '.githooks', 'pre-push');
    const agentsPath = join(root, 'AGENTS.md');
    const goodAgents = readFileSync(agentsPath, 'utf8');
    assert.equal(run([prePushPath], root).exitCode, 0);

    writeFileSync(agentsPath, '# Broken\n\n## Commands\n\n- run checks\n');
    const failingHook = run([prePushPath], root);
    assert.notEqual(failingHook.exitCode, 0, 'pre-push must block AGENTS.md missing Conventions');
    assert.equal(
      `${failingHook.stdout}\n${failingHook.stderr}`.includes(
        'missing required section: ## Conventions',
      ),
      true,
      `unexpected hook output:\n${failingHook.stdout}\n${failingHook.stderr}`,
    );
    writeFileSync(agentsPath, goodAgents);
    assert.equal(run([prePushPath], root).exitCode, 0);

    const optionalAdded = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(
      [
        'add',
        '--root',
        root,
        '--constraints',
        'repo/pr-ai-declaration,repo/github-agents-md',
        '--apply',
      ],
      root,
    );
    assert.notEqual(optionalAdded.applied, null);
    assertAllSelftestsPass(root, 6, ['fixture', 'file']);
    assertCleanAudit(root);

    const optionalRetired = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(
      [
        'retire',
        '--root',
        root,
        '--constraints',
        'repo/pr-ai-declaration,repo/github-agents-md',
        '--apply',
      ],
      root,
    );
    assert.notEqual(optionalRetired.applied, null);
    assert.equal(existsSync(join(root, '.github/AGENTS.md')), true);
    assert.equal(existsSync(join(root, '.github/PULL_REQUEST_TEMPLATE/ai-declaration.md')), true);
    assert.equal(readManifest(root).preset, 'governance');

    const retired = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(['retire', '--root', root, '--constraints', 'repo/agents-md', '--apply'], root);
    assert.equal(retired.applied !== null, true);
    assert.equal(existsSync(agentsPath), true, 'seeded AGENTS.md must be left on disk by retire');
    assert.equal(existsSync(join(root, 'scripts/check-agents-md.mjs')), false);
    assert.equal(readManifest(root).constraints.length, 3);
    assertCleanAudit(root);

    const readded = cliJson<{
      plan: { skipped: string[] };
      applied: { audit: AuditReport } | null;
    }>(['add', '--root', root, '--constraints', 'repo/agents-md', '--apply'], root);
    assert.deepEqual(readded.plan.skipped, ['AGENTS.md']);
    assert.notEqual(readded.applied, null);
    assert.equal(readManifest(root).preset, 'governance');
    assertAllSelftestsPass(root, 4, ['fixture', 'file']);
    assertCleanAudit(root);

    const prTemplatePath = '.github/file-selftest-e2e.md';
    mkdirSync(join(root, '.github'), { recursive: true });
    writeFileSync(join(root, prTemplatePath), '## Motivation\n\n## Changes\n\n## Testing\n');
    const manifest = readManifest(root);
    const withFileConstraint = validateManifest({
      ...manifest,
      preset: 'custom',
      constraints: [
        ...manifest.constraints,
        {
          id: 'repo/file-e2e',
          title: 'File-only constraint E2E',
          category: 'docs' as const,
          stages: [],
          mode: 'enforce' as const,
          checkCommand: [],
          remediation: 'Fill in the pull request template.',
          selftest: { mode: 'file' as const, files: [prTemplatePath] },
        },
      ],
    });
    writeFileSync(join(root, '.harness/manifest.json'), manifestText(withFileConstraint));

    const fileSelftests = cliJson<SelftestResult[]>(
      ['selftest', '--root', root, '--constraints', 'repo/file-e2e'],
      root,
    );
    assert.equal(fileSelftests.length, 1);
    assert.equal(fileSelftests[0]?.mode, 'file');
    assert.equal(fileSelftests[0]?.passed, true);
    assertCleanAudit(root);
    const auditReport = cliJson<AuditReport>(['audit', '--root', root], root);
    assert.equal(
      auditReport.findings.some(
        (finding) => finding.code === 'selftest-file' && finding.constraintId === 'repo/file-e2e',
      ),
      true,
    );

    writeFileSync(join(root, prTemplatePath), '');
    const failingSelftest = run(
      [
        process.execPath,
        CLI_PATH,
        'selftest',
        '--root',
        root,
        '--constraints',
        'repo/file-e2e',
        '--json',
      ],
      root,
    );
    assert.equal(failingSelftest.exitCode, 1, failingSelftest.stderr);
    const failedResults = JSON.parse(failingSelftest.stdout) as SelftestResult[];
    assert.equal(failedResults[0]?.mode, 'file');
    assert.equal(failedResults[0]?.passed, false);
  },
);

test(
  'sprint contract solo: init -> default check -> selftest -> trailing byte hash failure -> restore -> retire',
  { timeout: 180_000 },
  (t) => {
    const root = makeCleanProject(t, 'sprint-contract', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    const init = cliJson<{
      requiredPackages: string[];
      installCommand: string | null;
    }>(['init', '--root', root, '--constraints', 'repo/sprint-contract'], root);
    assert.deepEqual(init.requiredPackages, []);
    assert.equal(init.installCommand, null);
    const manifest = readManifest(root);
    assert.equal(manifest.preset, 'custom');
    assert.deepEqual(
      manifest.constraints.map((constraint) => constraint.stages),
      [[]],
    );
    assert.equal(manifest.hooks, undefined);
    assert.equal(existsSync(join(root, '.githooks')), false);
    assert.equal(existsSync(join(root, '.github')), false);
    assert.equal(
      (statSync(join(root, 'scripts/check-sprint-evidence.mjs')).mode & 0o111) !== 0,
      true,
    );

    runOk(['node', 'scripts/check-sprint-evidence.mjs'], root);
    assertAllSelftestsPass(root, 1);
    assertCleanAudit(root);

    const contractPath = join(root, 'docs/sprints/example.contract.json');
    const originalBytes = readFileSync(contractPath);
    writeFileSync(contractPath, Buffer.concat([originalBytes, Buffer.from(' ')]));
    const tampered = run(['node', 'scripts/check-sprint-evidence.mjs'], root);
    assert.notEqual(tampered.exitCode, 0);
    assert.equal(
      `${tampered.stdout}\n${tampered.stderr}`.includes('contractSha256 mismatch'),
      true,
      `expected hash mismatch output, got:\n${tampered.stdout}\n${tampered.stderr}`,
    );

    writeFileSync(contractPath, originalBytes);
    runOk(['node', 'scripts/check-sprint-evidence.mjs'], root);
    assertAllSelftestsPass(root, 1);

    const retired = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(['retire', '--root', root, '--constraints', 'repo/sprint-contract', '--apply'], root);
    assert.notEqual(retired.applied, null);
    assert.equal(existsSync(join(root, 'scripts/check-sprint-evidence.mjs')), false);
    assert.equal(existsSync(join(root, '.harness/fixtures/sprint-evidence')), false);
    assert.equal(existsSync(join(root, 'docs/sprints/README.md')), true);
    assert.equal(existsSync(contractPath), true);
    assert.equal(readManifest(root).constraints.length, 0);
    assertCleanAudit(root);
  },
);

test(
  'playwright evaluation: init subset -> install packages and Chromium -> real browser selftest -> lint/format and outputs clean',
  { timeout: 900_000 },
  async (t) => {
    const root = makeCleanProject(t, 'playwright-evaluation', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);

    const init = cliJson<{
      requiredPackages: string[];
      hooks: { installed: boolean };
    }>(
      ['init', '--root', root, '--constraints', 'ts/playwright-evaluation,ts/lint,ts/format'],
      root,
    );
    assert.deepEqual(init.requiredPackages, ['oxlint', 'prettier', '@playwright/test']);
    const manifest = readManifest(root);
    assert.equal(manifest.preset, 'custom');
    assert.deepEqual(
      manifest.constraints.find((c) => c.id === 'ts/playwright-evaluation')?.stages,
      [],
    );
    assert.equal(
      readFileSync(join(root, '.githooks/pre-commit'), 'utf8').includes('playwright'),
      false,
    );
    assert.equal(
      readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').includes('playwright'),
      false,
    );

    runOk(['pnpm', 'add', '-D', ...init.requiredPackages], root, 420_000);
    const browserInstall =
      process.platform === 'linux'
        ? ['pnpm', 'exec', 'playwright', 'install', '--with-deps', 'chromium']
        : ['pnpm', 'exec', 'playwright', 'install', 'chromium'];
    runOk(browserInstall, root, 600_000);

    const selftests = cliJson<SelftestResult[]>(['selftest', '--root', root], root, {
      ...process.env,
    });
    assert.equal(selftests.length, 3);
    assert.equal(
      selftests.every((r) => r.passed && r.mode === 'fixture'),
      true,
      JSON.stringify(
        selftests.filter((r) => !r.passed),
        null,
        2,
      ),
    );
    const pwSelftest = selftests.find((r) => r.constraintId === 'ts/playwright-evaluation');
    assert.ok(pwSelftest);
    assert.equal(pwSelftest.checks.length, 2);
    assert.match(pwSelftest.checks[0]?.output ?? '', /1 passed/);
    assert.match(pwSelftest.checks[1]?.output ?? '', /1 failed/);

    assertCleanAudit(root);

    for (const id of ['ts/lint', 'ts/format']) {
      const check = manifest.constraints.find((c) => c.id === id)?.checkCommand;
      assert.ok(check);
      const result = run(check, root, 120_000);
      assert.equal(result.exitCode, 0, `${id} failed:\n${result.stdout}\n${result.stderr}`);
    }

    const appServerProcess = spawn(
      process.execPath,
      [
        '-e',
        [
          "const http = require('node:http');",
          'const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<!doctype html><html><body><main>Evaluation target app</main></body></html>"); });',
          "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
          "server.listen(0, '127.0.0.1', () => process.stdout.write('PORT=' + server.address().port + '\\n'));",
        ].join('\n'),
      ],
      { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    try {
      const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timed out waiting for app server port')),
          10_000,
        );
        let buffer = '';
        appServerProcess.stdout?.setEncoding('utf8');
        appServerProcess.stdout?.on('data', (chunk: string) => {
          buffer += chunk;
          const match = /PORT=(\d+)/.exec(buffer);
          if (match) {
            clearTimeout(timer);
            resolve(Number(match[1]));
          }
        });
      });
      const baseUrl = `http://127.0.0.1:${port}`;
      const pwCommand = manifest.constraints.find(
        (c) => c.id === 'ts/playwright-evaluation',
      )?.checkCommand;
      assert.ok(pwCommand);
      const appRun = run(pwCommand, root, 120_000, {
        ...process.env,
        HARNESS_EVALUATION_BASE_URL: baseUrl,
      });
      assert.equal(appRun.exitCode, 0, `${appRun.stdout}\n${appRun.stderr}`);
    } finally {
      if (appServerProcess.exitCode === null) {
        appServerProcess.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            appServerProcess.kill('SIGKILL');
            resolve();
          }, 5_000);
          appServerProcess.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }

    assert.equal(existsSync(join(root, 'test-results')), false);
    assert.equal(existsSync(join(root, 'playwright-report')), false);
    for (const id of ['ts/lint', 'ts/format']) {
      const check = manifest.constraints.find((c) => c.id === id)?.checkCommand;
      assert.ok(check);
      const result = run(check, root, 120_000);
      assert.equal(
        result.exitCode,
        0,
        `post-run ${id} failed:\n${result.stdout}\n${result.stderr}`,
      );
    }
    assertCleanAudit(root);

    // CJS project without package.json "type": "module"; Chromium was already installed above.
    const cjsRoot = makeCleanProject(t, 'playwright-evaluation-cjs', 'pnpm@12.6.0');
    const cjsPkgPath = join(cjsRoot, 'package.json');
    const cjsPkg = JSON.parse(readFileSync(cjsPkgPath, 'utf8')) as Record<string, unknown>;
    delete cjsPkg.type;
    writeFileSync(cjsPkgPath, `${JSON.stringify(cjsPkg, null, 2)}\n`);
    assert.equal('type' in JSON.parse(readFileSync(cjsPkgPath, 'utf8')), false);

    const cjsInit = cliJson<{ requiredPackages: string[] }>(
      ['init', '--root', cjsRoot, '--constraints', 'ts/playwright-evaluation', '--no-hooks'],
      cjsRoot,
    );
    assert.deepEqual(cjsInit.requiredPackages, ['@playwright/test']);
    runOk(['pnpm', 'add', '-D', ...cjsInit.requiredPackages], cjsRoot, 420_000);

    const cjsSelftests = cliJson<SelftestResult[]>(['selftest', '--root', cjsRoot], cjsRoot);
    assert.equal(cjsSelftests.length, 1);
    assert.equal(cjsSelftests[0]?.constraintId, 'ts/playwright-evaluation');
    assert.equal(cjsSelftests[0]?.passed, true, JSON.stringify(cjsSelftests, null, 2));
    const cjsChecks = cjsSelftests[0]?.checks ?? [];
    assert.equal(cjsChecks.length, 2);
    assert.equal(cjsChecks[0]?.exitCode, 0);
    assert.equal(cjsChecks[0]?.passed, true);
    assert.equal(cjsChecks[1]?.exitCode !== null && cjsChecks[1]!.exitCode !== 0, true);
    assert.equal(cjsChecks[1]?.output.includes('Intentional missing heading'), true);
    assertCleanAudit(cjsRoot);
  },
);

test('CLI init with CI-only constraints omits local hook files and manifest.hooks', (t) => {
  const root = makeCleanProject(t, 'ci-only-init', 'pnpm@12.6.0');
  runOk(['git', 'init', '-q'], root);

  cliJson(['init', '--root', root, '--constraints', 'ts/coverage'], root);
  assert.equal(existsSync(join(root, '.githooks')), false);
  assert.equal(existsSync(join(root, '.github/workflows/ci.yml')), true);
  const manifest = readManifest(root);
  assert.equal(manifest.hooks, undefined);
  const hooksPath = run(['git', 'config', '--local', '--get', 'core.hooksPath'], root);
  assert.equal(hooksPath.exitCode, 1, hooksPath.stdout || hooksPath.stderr);
  assert.deepEqual(
    manifest.constraints.map((constraint) => constraint.stages),
    [['ci']],
  );
});

test(
  'ratchet rollout: init --ratchet lint+typecheck -> baseline capture -> hooks block only new violations -> enforce/ratchet roundtrip',
  { timeout: 300_000 },
  (t) => {
    const root = makeCleanProject(t, 'ratchet', 'pnpm@12.6.0');
    runOk(['git', 'init', '-q'], root);
    rmSync(join(root, 'src', 'index.test.ts'));
    const legacyPath = join(root, 'src', 'legacy.ts');
    const legacyTypePath = join(root, 'src', 'legacy-type.ts');
    writeFileSync(legacyPath, 'debugger;\nexport const legacyValue = 1;\n');
    writeFileSync(legacyTypePath, "export const legacyCount: number = 'not-a-number';\n");

    const init = cliJson<{
      warnings: string[];
      requiredPackages: string[];
    }>(
      [
        'init',
        '--root',
        root,
        '--constraints',
        'ts/lint,ts/typecheck',
        '--ratchet',
        'ts/lint,ts/typecheck',
      ],
      root,
    );
    assert.deepEqual([...init.requiredPackages].sort(), [
      '@types/node',
      'oxlint',
      'typescript@^6.0.3',
    ]);
    assert.equal(
      init.warnings.some((w) => w.includes('baseline --apply')),
      true,
    );

    runOk(['pnpm', 'add', '-D', ...init.requiredPackages], root, 300_000);

    const preBaselineAudit = run(
      [process.execPath, CLI_PATH, 'audit', '--root', root, '--json'],
      root,
    );
    assert.equal(preBaselineAudit.exitCode, 1);
    const preAuditReport = JSON.parse(preBaselineAudit.stdout) as AuditReport;
    assert.equal(
      preAuditReport.findings
        .filter((f) => f.severity === 'error')
        .every((f) => f.code === 'baseline-missing'),
      true,
    );

    const preCommitPath = join(root, '.githooks', 'pre-commit');
    const prePushPath = join(root, '.githooks', 'pre-push');
    assert.notEqual(run([preCommitPath], root).exitCode, 0);
    assert.notEqual(run([prePushPath], root).exitCode, 0);

    const dryBaseline = cliJson<{
      applied: null;
      plan: {
        constraints: Array<{ constraintId: string; initialized: boolean; baselineAfter: number }>;
      };
    }>(['baseline', '--root', root], root);
    assert.equal(dryBaseline.applied, null);
    assert.equal(dryBaseline.plan.constraints.length, 2);
    for (const summary of dryBaseline.plan.constraints) {
      assert.equal(summary.initialized, true);
      assert.equal(summary.baselineAfter, 1);
    }

    const appliedBaseline = cliJson<{
      applied: { audit: AuditReport } | null;
    }>(['baseline', '--root', root, '--apply'], root);
    assert.notEqual(appliedBaseline.applied, null);
    assert.equal(appliedBaseline.applied?.audit.summary.errors, 0);
    assertCleanAudit(root);

    const allowedCommitHook = run([preCommitPath], root);
    assert.equal(
      allowedCommitHook.exitCode,
      0,
      `${allowedCommitHook.stdout}\n${allowedCommitHook.stderr}`,
    );
    const allowedPushHook = run([prePushPath], root);
    assert.equal(
      allowedPushHook.exitCode,
      0,
      `${allowedPushHook.stdout}\n${allowedPushHook.stderr}`,
    );

    const extraPath = join(root, 'src', 'new-bad.ts');
    writeFileSync(extraPath, 'debugger;\n');
    const blockedHook = run([preCommitPath], root);
    assert.notEqual(blockedHook.exitCode, 0);
    assert.equal(
      `${blockedHook.stdout}\n${blockedHook.stderr}`.includes('new violation'),
      true,
      `${blockedHook.stdout}\n${blockedHook.stderr}`,
    );
    rmSync(extraPath);
    assert.equal(run([preCommitPath], root).exitCode, 0);

    const extraTypePath = join(root, 'src', 'new-type-error.ts');
    writeFileSync(extraTypePath, "export const badNumber: number = 'also-a-string';\n");
    const blockedPushHook = run([prePushPath], root);
    assert.notEqual(blockedPushHook.exitCode, 0);
    assert.match(`${blockedPushHook.stdout}\n${blockedPushHook.stderr}`, /TS2322/);

    rmSync(extraTypePath);
    assert.equal(run([prePushPath], root).exitCode, 0);

    writeFileSync(legacyPath, 'export const legacyValue = 1;\n');
    writeFileSync(legacyTypePath, 'export const legacyCount = 1;\n');
    assert.equal(run([preCommitPath], root).exitCode, 0);
    assert.equal(run([prePushPath], root).exitCode, 0);
    cliJson(['baseline', '--root', root, '--apply'], root);
    assertCleanAudit(root);
    assertAllSelftestsPass(root, 2);

    cliJson(['upgrade', '--root', root, '--enforce', 'ts/lint,ts/typecheck', '--apply'], root);
    assert.equal(readManifest(root).baseline, undefined);
    assert.equal(readFileSync(preCommitPath, 'utf8').includes('harness-ratchet.mjs'), false);
    assert.equal(readFileSync(prePushPath, 'utf8').includes('harness-ratchet.mjs'), false);
    assertCleanAudit(root);

    const ratchetUpgrade = run(
      [
        process.execPath,
        CLI_PATH,
        'upgrade',
        '--root',
        root,
        '--ratchet',
        'ts/lint,ts/typecheck',
        '--apply',
        '--json',
      ],
      root,
    );
    assert.equal(ratchetUpgrade.exitCode, 1, ratchetUpgrade.stderr || ratchetUpgrade.stdout);
    const ratchetUpgradeJson = JSON.parse(ratchetUpgrade.stdout) as {
      applied: { audit: AuditReport } | null;
    };
    assert.ok(ratchetUpgradeJson.applied !== null);
    assert.ok(ratchetUpgradeJson.applied.audit.summary.errors > 0);
    assert.equal(
      ratchetUpgradeJson.applied.audit.findings
        .filter((f) => f.severity === 'error')
        .every((f) => f.code === 'baseline-missing'),
      true,
    );
    assert.equal(readFileSync(preCommitPath, 'utf8').includes('harness-ratchet.mjs'), true);
    assert.equal(readFileSync(prePushPath, 'utf8').includes('harness-ratchet.mjs'), true);
    cliJson(['baseline', '--root', root, '--apply'], root);
    assertCleanAudit(root);
    assert.equal(run([preCommitPath], root).exitCode, 0);
    assert.equal(run([prePushPath], root).exitCode, 0);
  },
);
