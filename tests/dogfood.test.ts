import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { PROJECT_ROOT } from './helpers.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { manifestConstraint } from '../src/app/adapters.ts';
import { sha256 } from '../src/core/hash.ts';
import type {
  PackageManagerName,
  ProjectFacts,
  RenderContext,
  SelectionOptions,
  TemplateDefinition,
} from '../src/core/types.ts';

const CONTEXT_NAMES = ['pnpm-enforce', 'npm-report', 'pnpm-ratchet'] as const;

const TEMPLATE_PINS: Record<string, { version: number; sha256: string }> = {
  'ts/ratchet-wrapper': {
    version: 2,
    sha256: 'ad826ed3b6177be8a4e0b2d8b4352143d431cdabaf80199e6b91df1868a63793',
  },
  'repo/agents-md': {
    version: 1,
    sha256: '089b1a86b41af1e7e0443806a921f8b7ede22c9434393c18812aedb7ac7592e9',
  },
  'repo/pr-template': {
    version: 1,
    sha256: 'e65d8fff90f8f738792eb36f506987b00c60e28171a572e9122a19498ae6dd58',
  },
  'repo/pr-ai-declaration': {
    version: 1,
    sha256: '9484d4e26417c6397df7028c9564259bae23c27d1d34e2a9538af5ff2881ea74',
  },
  'repo/issue-template-bug': {
    version: 1,
    sha256: '6574538b8161132a2f3678e1bcf9f4def47ac2170c1cb507cd2241dff4bd864c',
  },
  'repo/issue-template-feature': {
    version: 1,
    sha256: 'bcdc8ed6147d70fd7cf6f6f1dbba30832f1ef982257c0c5713e6c2c4a81f462b',
  },
  'repo/issue-template-config': {
    version: 1,
    sha256: 'd24e9294f53263c861879d50225c9073089d063353ab8088d51244e8d129d3fb',
  },
  'repo/dependabot': {
    version: 1,
    sha256: '3a6d1ca743654ed6837aec781fd5ee8cfcd678d3f2de829b5b5a98ef04c2b3df',
  },
  'repo/github-agents-md': {
    version: 1,
    sha256: '147ad6499aaa49e09a9aa580230b3554b738ed4192a9cea6c3970f3e4965b776',
  },
  'repo/check-agents-md': {
    version: 1,
    sha256: '482a9a31f1a0a0e0790387dfb290e3075ec203f8b8d43b4ed1ee25ec3686dffc',
  },
  'repo/agents-md-good': {
    version: 1,
    sha256: 'cbc686ffc2af5b43850e73692ae55f1b92768e995f2520a80fa3fec66c2dcea0',
  },
  'repo/agents-md-bad': {
    version: 1,
    sha256: '652922e27a8ba7f9a2b5b61334cb4e566470e19a684134bd43eae65825fa53f2',
  },
  'ts/oxlint': {
    version: 1,
    sha256: '6cbbcb667cd3b77f6cff8bcf7919365aa32cdc1cb0b38a5072f77811e7845ac4',
  },
  'ts/prettier': {
    version: 1,
    sha256: 'b845544b1204cef790a0142147b9afb69ca29f616e4787c15dca8632b432d3fa',
  },
  'ts/prettier-ignore': {
    version: 2,
    sha256: '903dce030995296a73b6c9499d5435d7dc67aaf09b3b5d285913e5804b70659b',
  },
  'ts/tsconfig': {
    version: 1,
    sha256: 'e214e159c9f319ad65f502bc2b315cb2a37a54d2fb6d07b09965071e35dd43bc',
  },
  'ts/vitest': {
    version: 1,
    sha256: 'dfee6120f10578178c016ff41bc01257effd60e4974e3de0b77916e150913e6c',
  },
  'ts/no-empty-catch': {
    version: 1,
    sha256: 'd78d29a41a21a4a179018e6941e4aecdc34cda49c95da400ca5cc166bb542273',
  },
  'ts/no-empty-catch-good': {
    version: 1,
    sha256: '7a16d344b21723703417b15b79fcd2e32a6db440d5b08fe09bdec71a6b6ce94a',
  },
  'ts/no-empty-catch-bad': {
    version: 1,
    sha256: '621453c6962b10f91eb1744653269d583ea7496d94dbfd3025771af1d3194ee2',
  },
  'ts/no-unknown-cast-bad': {
    version: 1,
    sha256: 'f410542dd2e6bbd34e022359ba807ea9e32e0e21cedd6745262cf78d8bb81722',
  },
  'ts/no-unknown-cast-good': {
    version: 1,
    sha256: 'fedcb66e8d56cbf465b508dd3433e5366ddf4ba3f67e7f84ef0cfbbe8d99b552',
  },
  'ts/no-unknown-cast': {
    version: 1,
    sha256: '0b29a7ccd226ddc4a64b33eb272a5f002477657747898657259aa6cb5c1e052d',
  },
  'ts/lint-fixture-good': {
    version: 1,
    sha256: '7155e263f9df9ab6d97686d4d7284f09cba801c7b2bccc8a7e7403e4c9e87814',
  },
  'ts/lint-fixture-bad': {
    version: 1,
    sha256: '4e2ffaa20bd3d17f42482783e5725f7991c30b62d527df93d3f406745382ead4',
  },
  'ts/format-fixture-good': {
    version: 1,
    sha256: '48d14e8301343899afca1d2731008505217e0f53ec340ea5dcffd49441af0916',
  },
  'ts/format-fixture-bad': {
    version: 1,
    sha256: 'cbd9f2c4f103f2d1694ccfadb295a548e8ce4b797ccc62137adf1a89703ec707',
  },
  'ts/format-fixture-ignore': {
    version: 1,
    sha256: 'c0b1325703152ff8b903a47caae6c2a1b3ea79a55d83ec500a3508fb51df9161',
  },
  'ts/typecheck-fixture-good': {
    version: 1,
    sha256: 'f28df80ea13286a2a9385d87c93727f1fe72b886ab796841a17cb4d64bc3365a',
  },
  'ts/typecheck-fixture-bad': {
    version: 1,
    sha256: 'f3749285256ee3a1d36900067aa88d72ce6d72c7182a72ecdd752fcf28f4f997',
  },
  'ts/typecheck-fixture-config-good': {
    version: 1,
    sha256: 'c198a491f4d160957a502972229ef471c03c131eaace74a929251ad03991d651',
  },
  'ts/typecheck-fixture-config-bad': {
    version: 1,
    sha256: 'c494614eaa66acfb98adf40dfc2827564c186997b50118386c558cace9ccc9b1',
  },
  'ts/test-fixture-good': {
    version: 1,
    sha256: '080a480a1d716d038ebc08c6d16c50a9c0f2e7616096b8d7b771d0987af07a5a',
  },
  'ts/test-fixture-bad': {
    version: 1,
    sha256: '419b4b2c1bd4423084f6dc97a35b466f935b4eb577855fce932c1a1e8d2a08db',
  },
  'ts/test-fixture-config-good': {
    version: 3,
    sha256: 'd59c7eeee3b9d328a8f85561f2daf2e8acda6dfb6cdb4dbea5ed270fb6d21244',
  },
  'ts/test-fixture-config-bad': {
    version: 3,
    sha256: '6503620c0985333b587dd0186f702871e54f436baf19671776562b3e9d40414c',
  },
  'ts/coverage-fixture-good': {
    version: 1,
    sha256: 'de0f128e4be57d0ed320c54ff5471322e02080b5c41e49e095a86adeff2c3682',
  },
  'ts/coverage-fixture-good-test': {
    version: 1,
    sha256: '177d2d2bd26decbe456e27aea7ed7a2ecdc33e044c0f7a5e6f47a63d738c6292',
  },
  'ts/coverage-fixture-bad': {
    version: 1,
    sha256: 'df3b6dc8251e6fbbb9e39122c9cd4dd92056a7f8fb059d9a29c1517f3bf3c82c',
  },
  'ts/coverage-fixture-bad-test': {
    version: 1,
    sha256: '3b8ffd5a6c2bbf68f2570336148548c3c9248af282a0456740172856c28bcd43',
  },
  'ts/coverage-fixture-config-good': {
    version: 4,
    sha256: '1f3ee5ccb3821259a5f459fc870c3609783369c142977b7260fc44c0b9555578',
  },
  'ts/coverage-fixture-config-bad': {
    version: 4,
    sha256: 'b2e55ae274ee0d3d4639c1a355fd35a64e3f46941bee521ac8adfbbff83889f4',
  },
  'ts/pre-commit': {
    version: 3,
    sha256: 'e13d290b1f22845e350f68240afe67af969d10be725390abdc7657a0023cd0f9',
  },
  'ts/pre-push': {
    version: 4,
    sha256: '0ac97f89cf2a061abe07449628349b4492997534f68fe6448941b96bbb0f768f',
  },
  'ts/ci': {
    version: 5,
    sha256: '447fb8ae82f94a02c1a16de20fc5a9c60d5974df54a67c9ce53cce25f5dd4152',
  },
};

function makeFacts(packageManager: PackageManagerName): ProjectFacts {
  return {
    root: '/virtual/dogfood',
    name: 'dogfood',
    stack: 'typescript-node',
    packageManager,
    hasPackageJson: true,
    hasTsconfig: true,
    hasGit: true,
    existingFiles: [],
    ciFiles: [],
  };
}

function buildRepresentativeCases(): {
  contexts: RenderContext[];
  seededTemplateIds: Set<string>;
} {
  const allIds = typescriptAdapter
    .catalogConstraints(makeFacts('pnpm'))
    .map((constraint) => constraint.id);
  const specs: Array<{
    packageManager: PackageManagerName;
    projectName: string;
    selection: SelectionOptions;
    packageManagerSpec?: string;
    baselinePath?: string;
  }> = [
    {
      packageManager: 'pnpm',
      projectName: 'dogfood',
      selection: { constraints: allIds },
    },
    {
      packageManager: 'npm',
      projectName: 'dogfood-app',
      selection: { constraints: allIds, report: ['ts/lint', 'ts/format'] },
      packageManagerSpec: 'npm@10.0.0',
    },
    {
      packageManager: 'pnpm',
      projectName: 'dogfood',
      selection: { constraints: allIds, ratchet: ['ts/lint', 'ts/typecheck'] },
      packageManagerSpec: 'pnpm@9.12.3',
      baselinePath: '.harness/ratchet-baseline.json',
    },
  ];

  const contexts: RenderContext[] = [];
  const ownershipByTemplate = new Map<string, Set<string>>();
  for (const spec of specs) {
    const plan = typescriptAdapter.buildPlan(makeFacts(spec.packageManager), spec.selection);
    for (const file of plan.files) {
      const set = ownershipByTemplate.get(file.templateId) ?? new Set<string>();
      set.add(file.ownership);
      ownershipByTemplate.set(file.templateId, set);
    }
    contexts.push({
      projectName: spec.projectName,
      packageManager: spec.packageManager,
      ...(spec.packageManagerSpec === undefined
        ? {}
        : { packageManagerSpec: spec.packageManagerSpec }),
      constraints: plan.constraints.map(manifestConstraint),
      ...(spec.baselinePath === undefined ? {} : { baselinePath: spec.baselinePath }),
    });
  }

  const seededTemplateIds = new Set<string>();
  for (const [templateId, owners] of ownershipByTemplate) {
    if ([...owners].every((owner) => owner === 'seeded')) seededTemplateIds.add(templateId);
  }
  assert.equal(contexts.length, CONTEXT_NAMES.length);
  assert.ok(seededTemplateIds.size > 0);
  return { contexts, seededTemplateIds };
}

function combinedRenderHash(template: TemplateDefinition, contexts: RenderContext[]): string {
  const joined = contexts
    .map(
      (context) => `${context.packageManager}:${context.projectName}\n${template.render(context)}`,
    )
    .join('\n---\n');
  return sha256(joined);
}

test('template render pins catch output changes without a version bump', () => {
  const { contexts, seededTemplateIds } = buildRepresentativeCases();
  const templates = typescriptAdapter.templates;
  assert.deepEqual(Object.keys(TEMPLATE_PINS).sort(), templates.map((t) => t.id).sort());

  for (const template of templates) {
    const pin = TEMPLATE_PINS[template.id];
    assert.ok(pin, `missing TEMPLATE_PINS entry for ${template.id}`);
    assert.ok(
      template.version >= pin.version,
      `${template.id}: version decreased from ${pin.version} to ${template.version}`,
    );
    const hash = combinedRenderHash(template, contexts);
    if (!seededTemplateIds.has(template.id) && hash !== pin.sha256) {
      assert.ok(
        template.version > pin.version,
        `${template.id}: rendered output changed without bumping template.version (${pin.version}); bump version in templates.ts and update TEMPLATE_PINS, then document in docs/upgrade.md`,
      );
    }
    assert.equal(
      hash,
      pin.sha256,
      `${template.id}: rendered output differs from TEMPLATE_PINS (contexts: ${CONTEXT_NAMES.join(', ')}); if intentional, bump version when required and update TEMPLATE_PINS`,
    );
  }
});

const WHITESPACE_SCRIPT = join(PROJECT_ROOT, 'scripts', 'check-whitespace.mjs');

function runWhitespaceInTempDir(t: test.TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'harness-kit-ws-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  const result = spawnSync(process.execPath, [WHITESPACE_SCRIPT], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

test('check-whitespace.mjs accepts clean files and catches real defects', async (t) => {
  await t.test('clean repository passes with exit 0', () => {
    const result = runWhitespaceInTempDir(t, {
      'AGENTS.md': '# Project\n',
      'skills/harness-kit/SKILL.md': '# Skill\n',
      'src/ok.ts': 'export const value = 1;\n',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });

  const negatives: Array<{
    name: string;
    files: Record<string, string>;
    diagnostic: string;
  }> = [
    {
      name: 'trailing whitespace',
      files: { 'src/a.ts': 'const x = 1;  \n' },
      diagnostic: 'src/a.ts:1: trailing whitespace',
    },
    {
      name: 'CRLF line endings',
      files: { 'README.md': '# Title\r\n' },
      diagnostic: 'README.md: contains CR/CRLF line endings; use LF',
    },
    {
      name: 'missing final newline',
      files: { 'package.json': '{"name":"demo"}' },
      diagnostic: 'package.json: missing final newline',
    },
    {
      name: 'AGENTS.md line budget',
      files: { 'AGENTS.md': `${'line\n'.repeat(151)}` },
      diagnostic: 'AGENTS.md: exceeds 150-line budget (151 lines)',
    },
    {
      name: 'SKILL.md line budget',
      files: { 'skills/harness-kit/SKILL.md': `${'line\n'.repeat(151)}` },
      diagnostic: 'skills/harness-kit/SKILL.md: exceeds 150-line budget (151 lines)',
    },
  ];

  for (const item of negatives) {
    await t.test(`rejects ${item.name}`, () => {
      const result = runWhitespaceInTempDir(t, item.files);
      assert.equal(result.status, 1, `expected exit 1, stderr: ${result.stderr}`);
      assert.ok(
        result.stderr.includes(item.diagnostic),
        `expected stderr to include ${JSON.stringify(item.diagnostic)}, got:\n${result.stderr}`,
      );
    });
  }
});

const ALLOWED_FS_IMPORTS = new Set([
  'existsSync',
  'readFileSync',
  'statSync',
  'lstatSync',
  'readdirSync',
  'realpathSync',
  'readlinkSync',
  'accessSync',
]);
const DIRECT_WRITE_CALL =
  /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|mkdirSync|rmSync|unlinkSync|renameSync|copyFileSync|chmodSync|cpSync)\s*\(/;

const DYNAMIC_FS_IMPORT = /\bimport\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]/;

function findLayeringViolation(name: string, text: string): string | null {
  for (const match of text.matchAll(/\bimport\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
    const clause = (match[1] ?? '').trim();
    const specifier = match[2] ?? '';
    if (specifier === 'node:fs/promises' || specifier === 'fs/promises') {
      return `${name}: import from ${specifier} is forbidden in src/app (use applyChangeSet)`;
    }
    if (specifier !== 'node:fs' && specifier !== 'fs') continue;

    if (!(clause.startsWith('{') && clause.endsWith('}'))) {
      return `${name}: only named read-only imports from node:fs are allowed, got ${clause}`;
    }
    for (const part of clause.slice(1, -1).split(',')) {
      const trimmed = part.trim();
      if (trimmed === '' || trimmed.startsWith('type ')) continue;
      const importedName = trimmed.split(/\s+as\s+/)[0]?.trim() ?? '';
      if (!ALLOWED_FS_IMPORTS.has(importedName)) {
        return `${name}: fs import ${importedName} is not in the read-only allowlist (mutate files via applyChangeSet)`;
      }
    }
  }

  if (DYNAMIC_FS_IMPORT.test(text)) {
    return `${name}: dynamic fs import is forbidden in src/app (use applyChangeSet)`;
  }

  const callMatch = DIRECT_WRITE_CALL.exec(text);
  if (callMatch !== null) {
    return `${name}: direct write call ${callMatch[0]} is forbidden in src/app (build a ChangeSet and call applyChangeSet)`;
  }
  return null;
}

test('src/app never imports or calls direct filesystem write APIs', () => {
  const appDir = join(PROJECT_ROOT, 'src', 'app');
  const files = readdirSync(appDir)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.ok(files.length > 0);

  for (const name of files) {
    const text = readFileSync(join(appDir, name), 'utf8');
    const violation = findLayeringViolation(name, text);
    assert.equal(violation, null, violation ?? undefined);
  }
});

test('src/app layering guard accepts type-only imports and rejects fs bypasses', () => {
  const allowed = [
    "import type { Stats } from 'node:fs';",
    "import type * as fs from 'node:fs';",
    "import { type Dirent, readdirSync } from 'node:fs';",
    "import { readFileSync as read } from 'fs';",
    "import { applyChangeSet } from '../core/change-set.ts';",
  ];
  for (const text of allowed) {
    assert.equal(findLayeringViolation('sample.ts', text), null, text);
  }

  const forbidden = [
    "import { writeFileSync } from 'node:fs';",
    "import fs from 'node:fs';",
    "import * as fs from 'node:fs';",
    "import { readFileSync } from 'node:fs/promises';",
    "import { readdirSync } from 'fs/promises';",
    "await import('node:fs/promises')",
    "const fs = await import('node:fs')",
    "import('fs')",
    "writeFileSync('a.txt', 'x')",
  ];
  for (const text of forbidden) {
    assert.notEqual(findLayeringViolation('sample.ts', text), null, text);
  }
});
