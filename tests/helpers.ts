import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HarnessError } from '../src/core/errors.ts';

export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const REQUIRED_PACKAGES = [
  'oxlint',
  'prettier',
  'typescript',
  '@types/node',
  'vitest',
  '@vitest/coverage-v8',
];

export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof HarnessError && error.code === code;
}

export function makeTypeScriptProject(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-kit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify(
      {
        name: 'temp-project',
        private: true,
        type: 'module',
        packageManager: 'pnpm@12.6.0',
        devDependencies: Object.fromEntries(REQUIRED_PACKAGES.map((name) => [name, '^0.0.0'])),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(root, 'src', 'index.ts'),
    'export function add(left: number, right: number): number {\n  return left + right;\n}\n',
  );
  return root;
}
