import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { PackageManagerName, ProjectFacts, StackName } from './types.ts';

const KNOWN_CONFIG_FILES = [
  '.oxlintrc.json',
  '.oxlintrc.js',
  'eslint.config.js',
  'eslint.config.mjs',
  '.eslintrc.json',
  'tsconfig.json',
  'vitest.config.ts',
  'vitest.config.js',
  '.prettierrc',
  '.prettierrc.json',
  '.githooks',
  '.github/workflows/ci.yml',
];

interface PackageJsonShape {
  name?: string;
  packageManager?: string;
}

function readPackageJson(root: string): PackageJsonShape | null {
  const path = join(root, 'package.json');
  if (!existsSync(path)) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as PackageJsonShape) : {};
  } catch {
    return {};
  }
}

function detectPackageManager(
  root: string,
  packageJson: PackageJsonShape | null,
): PackageManagerName | null {
  const declared = packageJson?.packageManager?.split('@')[0];
  if (declared === 'pnpm' || declared === 'npm' || declared === 'yarn' || declared === 'bun') {
    return declared;
  }

  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'package-lock.json'))) return 'npm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun';

  return packageJson === null ? null : 'npm';
}

function detectStack(root: string): StackName {
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))) {
    return existsSync(join(root, 'package.json')) ? 'typescript-node' : 'python';
  }

  if (existsSync(join(root, 'package.json')) || existsSync(join(root, 'tsconfig.json'))) {
    return 'typescript-node';
  }

  return 'unknown';
}

function listCiFiles(root: string): string[] {
  const files: string[] = [];
  const workflowDirectory = join(root, '.github', 'workflows');

  if (existsSync(workflowDirectory) && statSync(workflowDirectory).isDirectory()) {
    for (const name of readdirSync(workflowDirectory)) {
      if (name.endsWith('.yml') || name.endsWith('.yaml')) {
        files.push(`.github/workflows/${name}`);
      }
    }
  }

  if (existsSync(join(root, '.gitlab-ci.yml'))) {
    files.push('.gitlab-ci.yml');
  }

  return files.sort();
}

export function detectProject(root: string): ProjectFacts {
  const packageJson = readPackageJson(root);
  const existingFiles = KNOWN_CONFIG_FILES.filter((file) => existsSync(join(root, file)));

  return {
    root,
    name: packageJson?.name ?? basename(root),
    stack: detectStack(root),
    packageManager: detectPackageManager(root, packageJson),
    hasPackageJson: packageJson !== null,
    hasTsconfig: existsSync(join(root, 'tsconfig.json')),
    hasGit: existsSync(join(root, '.git')),
    existingFiles,
    ciFiles: listCiFiles(root),
  };
}
