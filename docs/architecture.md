# Architecture

## Purpose

`harness-kit` is a constraint-engineering tool. It helps an agent and a project owner decide which harness constraints a project needs, generate those constraints as project-owned files, prove that they can fail, audit drift, and upgrade them safely.

It is not:

- a runtime library imported by the target project;
- a new rule engine or a universal constraint DSL;
- a replacement for the project's formatter, linter, type checker, or test runner;
- an LLM. The calling agent performs design judgment and user interaction.

The generated checks use native project tools. The tool is involved only when constraints are designed, generated, verified, audited, or upgraded.

## Layers

```text
skill / (later) DSH plugin
            |
            v
        CLI commands
            |
            v
   application use cases
   inspect, plan, init, add, retire, selftest, audit, upgrade, resolve
            |
            v
       core domain
   project, constraint, manifest, change plan, audit report
            |
            v
 adapters: filesystem, command runner, TypeScript, (later) Python
```

The CLI is a thin argument parser. It does not contain template logic, manifest rules, or file-writing policy.

The application layer coordinates use cases. It never writes files directly; it produces a `ChangeSet` and delegates application of that change set to the core.

The core layer owns:

- manifests and their versions;
- constraint metadata;
- ownership (`managed`, `seeded`, `manual`);
- file hashes;
- change plans and preconditions;
- audit findings;
- selftest results.

Adapters own language-specific knowledge. Each constraint declares the files and packages it needs so subset selection (`constraints` / `exclude` / `report`) filters constraints, files, hooks/CI stages, and `requiredPackages` consistently:

- project detection;
- native tool names and commands;
- template rendering;
- fixture paths and selftest command arguments;
- which constraints are available for a stack.

## Plan and apply

Every file-mutating operation goes through the same two phases.

1. A use case renders proposed content and builds a `ChangeSet`.
2. The core validates and applies the `ChangeSet`.

Each file change records:

- `path`;
- `action`: `create`, `update`, `merge`, `delete`, or `skip`;
- `ownership`;
- the expected current hash, when updating or deleting;
- the proposed content and hash;
- whether confirmation is required.

Before writing anything, apply checks every path and every hash. It refuses to overwrite a modified managed file. It writes `merge` proposals as `<path>.new` instead of replacing the original. The manifest is written last, after all file operations succeed.

`init`, `add`, `retire`, `upgrade`, and `resolve` share this path, so file-mutation safety does not depend on a second implementation. Manifest writes on non-`init` change sets verify `expectedManifestHash` before any file operation. Atomic file writes preserve an existing file's permission bits when `mode` is omitted, and `delete` prunes empty parent directories inside the project root without touching non-empty directories.

## Generated artifacts

Generated files are copied into the target project. They are not loaded from the tool at runtime:

- `.oxlintrc.json`;
- `.prettierrc.json` and `.prettierignore`;
- `vitest.config.ts`;
- `scripts/check-no-empty-catch.mjs`;
- `.harness/fixtures/...`;
- `.githooks/pre-commit` and/or `.githooks/pre-push` (only for stages used by the selected constraints);
- `.github/workflows/ci.yml` (only when selected constraints include the `ci` stage);
- `.harness/manifest.json`.

`tsconfig.json` is seeded only when the target project lacks one. A project-owned file is never silently replaced during initialization.

## Native-first constraint definitions

There is no rule interpreter. A constraint is a metadata record plus one of:

- a command that invokes an existing tool;
- a project-owned check script;
- a config file that changes an existing tool's behavior.

For example, "no empty catch" is metadata plus a TypeScript-compiler-API script plus fixture files. "Type checking" is metadata plus a command that invokes `tsc --noEmit`. The metadata exists so the tool can audit wiring, self-tests, ownership, and retirement; it does not execute arbitrary rule logic.

## Agent entry points

The portable skill supplies the design workflow and guardrails. It calls the same CLI as the DSH plugin. A DSH plugin, when added, must be a thin wrapper around the same commands and core code. It must not have its own templates or upgrade policy.

The CLI is deterministic and model-free. It exports JSON as well as human-readable output so an agent can reason over a plan without scraping prose.
