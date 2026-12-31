#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import ts from 'typescript';

const targets = process.argv.slice(2);
const roots = targets.length > 0 ? targets : ['src'];
const failures = [];

if (typeof ts.createSourceFile !== 'function') {
  console.error(
    'check-no-empty-catch requires the TypeScript 6 JavaScript compiler API (typescript@^6.0.3).',
  );
  process.exit(1);
}

function isSourceFile(name) {
  return /\.(?:ts|tsx|mts|cts)$/.test(name) && !name.endsWith('.d.ts');
}

function collectFiles(root) {
  if (!existsSync(root)) {
    return [];
  }

  if (statSync(root).isFile()) {
    return isSourceFile(root) ? [root] : [];
  }

  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'coverage') {
      continue;
    }

    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(path));
    } else if (isSourceFile(path) && extname(path) !== '') {
      files.push(path);
    }
  }
  return files;
}

function hasExplanatoryComment(sourceFile, block) {
  const text = sourceFile.getFullText();
  const inner = text.slice(block.getStart(sourceFile) + 1, block.end - 1);
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    inner,
  );

  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const isLine = token === ts.SyntaxKind.SingleLineCommentTrivia;
    if (!isLine && token !== ts.SyntaxKind.MultiLineCommentTrivia) {
      continue;
    }
    const comment = scanner.getTokenText();
    const content = isLine ? comment.slice(2) : comment.slice(2, -2);
    const body = content
      .split('\n')
      .map((line) => {
        let value = line.trim();
        while (value.startsWith('*')) {
          value = value.slice(1).trim();
        }
        return value;
      })
      .join(' ');
    if (body.trim().length > 0) {
      return true;
    }
  }
  return false;
}

for (const root of roots) {
  for (const file of collectFiles(root)) {
    const text = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

    function visit(node) {
      if (
        ts.isCatchClause(node) &&
        node.block.statements.length === 0 &&
        !hasExplanatoryComment(sourceFile, node.block)
      ) {
        const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        failures.push({
          file: relative(process.cwd(), file) || file,
          line: position.line + 1,
          column: position.character + 1,
        });
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      `${failure.file}:${failure.line}:${failure.column}: empty catch block. Handle the error or explain why it is safe to ignore.`,
    );
  }
  process.exitCode = 1;
}
