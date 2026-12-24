# Architecture

## Purpose

`harness-kit` is a constraint-engineering tool. It helps an agent and a project owner decide which harness constraints a project needs, generate those constraints as project-owned files, prove that they can fail, audit drift, and upgrade them safely.

It is not:

- a runtime library imported by the target project;
- a new rule engine or a universal constraint DSL;
- a replacement for the project's formatter, linter, type checker, or test runner;
- an LLM. The calling agent performs design judgment and user interaction.

The generated checks use native project tools. The tool is involved only when constraints are designed, generated, verified, audited, or upgraded. For the core invariants, state models, and a worked end-to-end example connecting this architecture, see [methodology.md](methodology.md) ([中文](methodology.zh-CN.md)).

## Layers

```text
skill / (later) DSH plugin
            |
            v
    CLI (src/cli)
            |
            v
application use cases (src/app)
  |                        |
  v                        v
core (src/core)      stack adapters (src/adapters)
  ^                        |
  |________________________|
  (adapters depend on core types/helpers; core never imports adapters or app)
```

The CLI entry point `src/cli/main.ts` is a thin command dispatcher; argument parsing/validation lives in `src/cli/args.ts` and human/JSON output formatting in `src/cli/format.ts`. It does not contain template logic, manifest rules, or file-writing policy.

The application layer coordinates use cases and selects the stack adapter (`adapterFor` in `src/app/adapters.ts`). It never writes project files directly; it produces a `ChangeSet` and delegates application of that change set to the core.

The core layer (`src/core/`) owns stack-agnostic domain rules and IO primitives:

- project fact detection (`project.ts` probes the filesystem for `ProjectFacts`: stack label, package manager, existing CI/config files);
- manifests and their versions (`manifest.ts`), constraint metadata (`types.ts`), and the shared stage-to-file mapping (`stages.ts` `stageFile`, the single definition used by both adapters and application code);
- pure preset/selection resolution and preset-label computation (`selection.ts` `resolveSelection` and `computePreset`, shared by adapters and `validateSelection` so selection rules never drift);
- pure ratchet helpers (`ratchet.ts`: baseline path/wrapper path constants, `ratchetWrapperCommand` and `expectedWiringText` for mode-aware stage/audit expectations, extractor command formatting, `parseViolations` fingerprint extraction, multiset `compareFingerprints`, and baseline JSON validation/serialization) — shared by the TS adapter templates, `wiring.ts`, `audit.ts`, `upgrade.ts`, and `resolve.ts` so every caller expects the exact same wrapper command string;
- ownership (`managed`, `seeded`, `manual`), file hashes, and path containment;
- change plans, preconditions, and preflight/apply (`change-set.ts`), backed by atomic file writes (`files.ts`) and the argument-array command runner (`commands.ts`);
- audit findings and selftest results.

Adapters (`src/adapters/`) own language- and stack-specific knowledge. Each adapter exposes `presets` (`PresetDefinition` entries of `{ name, constraints }`; omitting `--preset` defaults to the `minimal` preset, falling back to `presets[0]` when no `minimal` preset is defined) and `catalogConstraints(facts)` (the full catalog of constraints, including opt-in presets' members). `buildPlan(facts, selection)` returns the selected constraints for `preset` / `constraints` / `exclude` / `report` / `ratchet` / `noCi` (default `minimal` when omitted; `noCi` strips `ci` from the returned constraints' effective `stages`, which also drives stage-file selection and manifest `stages`); callers that inspect the full catalog (`validateSelection`, `audit` known-id filtering, `add`, `retire`, `upgrade`) must use `catalogConstraints(facts)` rather than a default `buildPlan` so constraints outside `minimal` remain known for add/retire/upgrade/audit. Each constraint declares the files and packages it needs so subset selection filters constraints, files, hooks/CI stages, and `requiredPackages` consistently. Adapters decide:

- native tool names, commands, and package specs;
- template rendering and file templates;
- fixture paths and selftest command arguments;
- which constraints and stages belong to a constraint;

while stage identifiers map to on-disk paths through core `stageFile` so adapters and `audit`/`upgrade` never disagree on stage file locations.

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
- `.oxlintrc-no-explicit-any.json` (only for optional `ts/no-explicit-any`, isolated from shared lint config);
- `.prettierrc.json` and `.prettierignore`;
- `vitest.config.ts`;
- `scripts/check-no-empty-catch.mjs`;
- `scripts/check-no-unknown-cast.mjs` (only when the optional `ts/no-unknown-cast` constraint is selected);
- `scripts/check-architecture.mjs` and seeded `.harness/architecture.json` dependency rules (only for optional `ts/architecture`);
- `scripts/check-sprint-evidence.mjs` (managed, executable), seeded `docs/sprints/README.md`, `example.contract.json`, and `example.evaluation.json`, and good/bad fixture pairs under `.harness/fixtures/sprint-evidence/` (only for optional `repo/sprint-contract`);
- `playwright.harness.config.ts` and `e2e/example.spec.ts` (both `seeded`) plus managed `.harness/fixtures/playwright/` config, `server.mjs`, and `good.spec.ts`/`bad.spec.ts` (only for optional `ts/playwright-evaluation`, which depends on `@playwright/test` in `requiredPackages` but needs an explicit `playwright install chromium` step afterwards);
- `.harness/fixtures/...`;
- `.githooks/pre-commit` and/or `.githooks/pre-push` (only for stages used by the selected constraints);
- `.github/workflows/ci.yml` (only when selected constraints include the `ci` stage);
- `.harness/manifest.json`.

`tsconfig.json` is seeded only when the target project lacks one. A project-owned file is never silently replaced during initialization.

## Native-first constraint definitions

There is no rule interpreter. A constraint is a metadata record plus one of:

- a command that invokes an existing tool;
- a project-owned check script;
- a config file that changes an existing tool's behavior;
- a pure-file template with `stages: []`, `checkCommand: []`, and `selftest: { mode: "file", files: [...] }` (file-presence/content selftest only, no hook or CI wiring).

A command-backed constraint may also declare `stages: []` when it is meant to be run directly or by a project-owned job rather than wired into harness hooks/CI: `ts/coverage` under `--no-ci` (effective `stages: []`) and opt-in `repo/sprint-contract` (catalog `stages: []`, non-empty `checkCommand`, `fixture` selftest) follow this shape. `audit` checks their file tracking and selftest configuration, skips hook/CI wiring for empty `stages`, and does not emit `report-mode` warnings for them even in `report` mode. `ts/playwright-evaluation` also uses `stages: []` with a non-empty PM-prefixed `playwright test` `checkCommand`: its fixture selftest starts a local `node:http` server via Playwright `webServer` and drives headless Chromium against two real specs so the negative fixture fails on a real assertion diagnostic (`Intentional missing heading`) rather than browser startup failure. Both seeded `playwright.harness.config.ts` and fixture output dirs write under `node_modules/.cache/harness-playwright/` with `reporter: 'list'`, so browser runs do not modify shared tsconfig/vitest/lint/format configs or leave unignored `test-results`/`playwright-report` directories at the project root. `repo/sprint-contract`'s `check-sprint-evidence.mjs` is a read-only zero-dependency validator of contract/evaluation JSON pairs and SHA-256 hashes; like `ratchet` wrapper execution separation, it validates recorded evidence rather than executing the declared commands, and its `fixture` selftest (positive/negative directories) proves it can reject a below-threshold evaluation — it never self-runs against the project's real `docs/sprints` during `selftest`.

Ratchet mode (`mode: "ratchet"`) keeps `checkCommand` as the underlying tool command and renders `node scripts/harness-ratchet.mjs ...` (generated from template `ts/ratchet-wrapper`) into stage files and `audit` expectations. The wrapper runs the underlying command with non-interactive output flags and compares violation fingerprint multisets against `.harness/ratchet-baseline.json` (whose SHA-256 is recorded in `manifest.baseline.sha256`); it fails closed on new violations, missing/unrecorded baselines, signal-terminated or crashing tools (`exitCode === null`, non-zero exit with zero findings, or global `tsc` `error TS...` lines), and its `parseViolations` twin in `src/core/ratchet.ts` shares identical extraction/hashing logic. Baseline capture and shrink-only updates are an application use case in `src/app/baseline.ts` (`planBaseline`/`applyBaseline`) that runs tools via `runCommand` and applies writes through `applyChangeSet` (`command: 'baseline'`), never by writing files directly. Recorded baselines are never re-captured (missing/invalid/modified baselines must be restored from version control), and leaving ratchet entirely removes `manifest.baseline` from the manifest.

For example, "no empty catch" is metadata plus a TypeScript-compiler-API script plus fixture files. `ts/architecture` uses the same compiler-API pattern with project-owned seeded dependency rules, and its `architecture` ratchet extractor fingerprints file/rule/normalized-imported-target without line numbers. "Type checking" is metadata plus a command that invokes `tsc --noEmit`. The metadata exists so the tool can audit wiring, self-tests, ownership, and retirement; it does not execute arbitrary rule logic.

## Agent entry points

The portable skill supplies the design workflow and guardrails. It calls the same CLI as the DSH plugin. A DSH plugin, when added, must be a thin wrapper around the same commands and core code. It must not have its own templates or upgrade policy.

The CLI is deterministic and model-free. It exports JSON as well as human-readable output so an agent can reason over a plan without scraping prose.
