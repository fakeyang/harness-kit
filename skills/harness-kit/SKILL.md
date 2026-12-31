---
name: harness-kit
description: Design, generate, verify, audit, and safely upgrade project-specific software constraints such as hooks, CI gates, linters, type checks, tests, coverage, architecture rules, and documentation checks. Use when starting a new project harness, reviewing an existing one, or changing generated constraints.
---

# Harness Kit

Use `harness-kit` to help a project owner choose and maintain constraints that match the project rather than copying another repository's rules.

The tool is deterministic. You provide design judgment and conversation; the CLI performs file generation, hash checks, wiring checks, and self-tests.

## Command

Locate the CLI in this order and use one resolved command form consistently for the session:

1. Project-local binary in the target project: `pnpm exec harness-kit` (pnpm projects) or `npx --no-install harness-kit` (npm projects). For yarn or bun projects use `node_modules/.bin/harness-kit` (after the owner installs the package).
2. Global `harness-kit` on `PATH` (check with `command -v harness-kit`).
3. If neither exists, tell the user the CLI is missing and ask how to install it; do not silently install global packages. Until the package is published to npm, a local checkout can be installed globally with `pnpm install && pnpm run build` followed by `npm install -g .` from the checkout root (npm links the checkout without running `prepack`, so `dist/` must be built first and the checkout kept in place). Once published, `npm install -g harness-kit` (global) or `pnpm add -D harness-kit` (project devDependency) work. Inside a harness-kit checkout you can also run `node src/cli/main.ts` (Node >=22.18) or `node dist/cli/main.js` (after `pnpm run build`) directly.

The CLI runs on Node and the first adapter targets TypeScript/Node projects.

Host platform scope: harness-kit is currently verified on Linux and macOS (CI runs on `ubuntu-latest`); **native Windows is not supported yet**. For a user on Windows, recommend **WSL2** instead of running in PowerShell/cmd: inside a WSL2 distro (for example Ubuntu), with Node >=22.18, git, and pnpm/npm installed inside WSL, clone both the harness-kit checkout (until published to npm) and the target project into the WSL filesystem (for example `~/code/...`, not `/mnt/c/...`), install the CLI there, and run all `harness-kit` commands, the agent session itself, `selftest`, `baseline --apply`, and git hooks inside WSL. Do not run `init`/`add`/`baseline` on native Windows or claim native Windows is verified: `.cmd` spawning and POSIX executable-bit checks are not yet adapted. Capture ratchet baselines in the same Linux/WSL environment as CI.

Always use `--json` when you need to inspect structured results:

```sh
harness-kit inspect --root <project> --json
harness-kit plan --root <project> --json
harness-kit init --root <project> --json
harness-kit add --root <project> --constraints ts/coverage --json
harness-kit add --root <project> --constraints ts/coverage --apply --json
harness-kit retire --root <project> --constraints ts/coverage --json
harness-kit retire --root <project> --constraints ts/coverage --apply --json
harness-kit selftest --root <project> --json
harness-kit selftest --root <project> --constraints ts/lint,ts/coverage --json
harness-kit audit --root <project> --json
harness-kit upgrade --root <project> --json
harness-kit upgrade --root <project> --enforce ts/lint --json
harness-kit upgrade --root <project> --enforce ts/lint --apply --json
harness-kit upgrade --root <project> --apply --selftest --json
harness-kit resolve --root <project> --json
harness-kit resolve --root <project> --apply --json
harness-kit baseline --root <project> --json
harness-kit baseline --root <project> --apply --json
```

Useful flags on `plan` and `init`:

- `--preset minimal` (default: seven constraints — the six `ts/*` constraints plus `repo/agents-md`, zero added npm packages) or `--preset governance` (`repo/agents-md`, `repo/pr-template`, `repo/issue-templates`, `repo/dependabot`); do not combine `--preset` with `--constraints`/`--exclude` (`preset-selection-conflict`).
- `--constraints ts/lint,ts/typecheck`: select a subset of catalog constraint ids (`ts/lint`, `ts/format`, `ts/typecheck`, `ts/test`, `ts/coverage`, `ts/no-empty-catch`, `repo/agents-md`, `repo/pr-template`, `repo/issue-templates`, `repo/dependabot`, plus optional `ts/no-unknown-cast` for an AST check forbidding `as unknown` casts including `as (unknown)` and `<unknown>` on `pre-push`/`ci` (uses `typescript@^6.0.3`, supports `enforce`/`report` only, outside `minimal`), `repo/pr-ai-declaration` for a separate `?template=ai-declaration.md` PR template with an AI table, and `repo/github-agents-md` for `.github/AGENTS.md`). All `repo/*` governance constraints need zero extra npm packages and `seeded` files (skipped untracked and left byte-for-byte unchanged if already on disk, left on disk by `retire`). `repo/agents-md` is the only `repo/*` item in default `minimal` (it adds zero npm packages while giving every new default project an `AGENTS.md` workflow convention and deterministic section/line check; `--exclude repo/agents-md` opts out with `custom`). It checks non-empty `## Commands`/`## Conventions` and <=150 lines on `pre-push`/`ci` — including an existing untracked `AGENTS.md`, whose sections/line count are checked at run time even though `selftest`/`audit` and `AGENTS.md` bytes are untouched — and its seeded skeleton includes a concise `## Delivery principles` section recommending separate Planner/Generator/Evaluator agents or independent contexts when supported and explicit disclosure when independent evaluation is unavailable. The three pure-file governance `repo/*` and optional pure-file `repo/*` constraints (`stages: []`, `selftest.mode: "file"`) only check file presence/non-blank content (`audit` `selftest-file` info) — do not present them to the owner as enforced gates.
- Optional `ts/architecture` checks relative TypeScript imports/re-exports/dynamic imports against seeded `.harness/architecture.json` `{ from, forbid }` directory rules on `pre-push`/`ci` (TypeScript 6 AST, outside `minimal`, supports `enforce`/`report`/`ratchet`). Preserve and review project edits to this config; package imports and tsconfig aliases are not resolved.
- Optional `ts/no-explicit-any` runs Oxlint with separate managed `.oxlintrc-no-explicit-any.json` on `pre-commit`/`ci`, leaving shared lint config unchanged; it supports `enforce`/`report`/`ratchet` and has real good/bad fixtures.
- `--exclude ts/coverage`: exclude specific constraint ids from the selection.
- `--no-ci` (also valid on `add`): record effective `stages` without `ci` and omit `ci.yml` (configs, `checkCommand`, and self-tests still generate/run; `ts/coverage` gets `stages: []` with config and fixture selftest intact). `audit` checks only declared `stages` and `upgrade` preserves them. For `add --no-ci`, existing `ci.yml` is left alone when other constraints still use `ci`. Distinct from `--no-hooks` (which only avoids setting `core.hooksPath`). Suggest `--no-ci` for non-GitHub or hooks-only owners; it does not change `preset` labels.
- `--report ts/lint`: run specific selected constraints in `report` mode (non-blocking: `|| true` in hooks, `continue-on-error: true` in CI). Default is `enforce`.
- `--ratchet ts/lint` (only on ratchet-capable command constraints `ts/lint`, `ts/format`, `ts/typecheck`, `ts/no-empty-catch`, `ts/architecture`, `ts/no-explicit-any`): block new violations via a baseline wrapper (`scripts/harness-ratchet.mjs`) while allowing grandfathered ones; cannot combine with `--report` on the same id (`invalid-ratchet-constraint`). After installing dependencies run `harness-kit baseline` (dry run) then `harness-kit baseline --apply` to capture initial baselines (`baseline --apply` exits non-zero on post-apply `audit` errors; warnings do not). Ratchet hooks and `audit` fail closed (`baseline-missing`/`baseline-modified`) until baseline exists and matches the manifest hash. `--constraints a,b` on `baseline` limits which ratchet constraints to update. A recorded baseline that is missing, corrupted, or hand-edited is never re-captured by `baseline --apply`: restore it from version control (`git checkout -- <path>`). Switching all ratchet constraints back to `enforce`/`report` clears `manifest.baseline`, so re-entering ratchet needs a fresh `baseline --apply` (which overwrites any leftover baseline JSON file).
- `--adopt` (on `init` and `add`): keep conflicting existing files unchanged and record them as `manual` ownership (recording the template's expected `mode` so `audit` flags non-executable adopted hooks without chmodding them).

On `add`: `--constraints` is required, `--report` sets `report` mode on added constraints only, and `--adopt` / `--no-hooks` work as on `init`. On `retire`: `--constraints` is required and lists constraint ids currently in the manifest. Both `add` and `retire` are dry runs without `--apply`.

Useful flags on other commands: `--path` (with `resolve`, limit to specific sidecar paths), `--constraints` (with `selftest`, run only those manifest constraints), `--enforce <ids>` / `--report <ids>` (with `upgrade`, switch existing manifest constraints between `enforce` and `report`; clean stage files are rewritten, locally modified stage files get `.new` sidecars that finish via merge + `resolve --apply`, and `audit` warns `report-mode` until constraints leave `report`), and `--selftest` (with `upgrade --apply`, `add --apply`, or `retire --apply`, run self-tests after applying).

## Workflow

1. Run `inspect`.
2. Before designing, ask about real failures and project-specific rules:
   - What has caused rework or production incidents recently?
   - Where are the architectural boundaries, and which dependency directions are forbidden?
   - Which APIs, file formats, or persisted data must remain compatible?
   - Are there existing tools or configs the project wants to keep? If the project already has a prettier/oxlint config or `ci.yml`, which ones should harness-kit generate versus adopt?
   - Is this a greenfield or legacy codebase? For legacy code, select only the needed constraints with `--constraints` and prefer `--report` for non-blocking rollout over an immediate blocking gate.
3. Run `plan` with the candidate `--constraints` / `--exclude` / `--report` flags. It is read-only. Explain the proposed constraints, files, modes, and trade-offs. Do not accept a long checklist just because it exists.
4. Get explicit approval for the plan, including the required package install command and whether to use `--adopt` for conflicting files.
5. Run `init` with the approved selection flags. Without `--adopt`, `init` refuses to overwrite conflicting files. With `--adopt`, adopted files are kept unchanged as `manual` and must be checked by `audit` (wire any reported missing commands into adopted hooks/CI before claiming wiring is verified). Use `--no-hooks` only if the owner wants to keep an existing `core.hooksPath`.
6. Run the suggested package install command if the user approves it.
7. Run `selftest`. A command check without a positive and a negative fixture that proves the real check fails must not be presented as verified (`smoke` only proves exit 0; `selftest.mode: "file"` only proves listed files exist, are non-blank, and parse as JSON when `.json`, not that a business gate is enforced). Report mode constraints must still pass their self-tests.
8. Run `audit`.
9. To extend or trim an initialized project:
   - Add constraints: run `add --constraints ...` (dry run) and show `changes`, `adopted`, `warnings`, and `missingPackages` / `installCommand`. Get approval before `add --apply` and before running any package install command. `add` fails preflight with `add-conflict` on locally modified, `manual`, or missing non-`managed` stage files, unresolved `.new` sidecars on stage files it would rewrite, and with `hooks-conflict` on a non-`.githooks` `core.hooksPath` unless `--no-hooks` is passed (`--no-hooks` never changes `core.hooksPath`). Resolve sidecars (`resolve --apply`) and other conflicts or wire manually first. After installing missing packages, run `selftest` and `audit`.
   - Retire constraints: run `retire --constraints ...` (dry run) and show `removed`, `left` (files left on disk untracked), `notices` (including `.new` sidecars or manual unwiring), and `removedPackages` (never uninstall packages without explicit approval). After approval run `retire --apply` (optionally `--selftest`); sidecars next to still-tracked stage files are merged and finished with `resolve --apply`, sidecars next to deleted unmodified `managed` targets are deleted with them, and sidecars next to left/untracked (or already absent) targets stay on disk untracked and are named in `notices` (merge or delete them manually — `audit` and `resolve` no longer track them). If a constraint id was removed from the catalog (`upgrade` reports `constraint-removed`), `retire` removes its manifest entry and untracks missing-template files while leaving their disk bytes unchanged (closing `template-missing`/`file-missing` errors); it does not report `removedPackages` for removed catalog entries, so afterwards list any leftover on-disk files and npm packages for the owner and let them delete/uninstall manually only after confirming nothing references them.
10. For later upgrades: run `upgrade` (dry run) and show `changes`, `notices`, and `suggestions`. To tighten a `report` rollout after review, propose `upgrade --enforce <ids>` (and `upgrade --report <ids>` to relax; `upgrade --ratchet <ids>` switches supported constraints to ratchet mode, which then needs `baseline --apply` after package install (`upgrade --apply` exits non-zero on post-apply `audit` errors, so this intermediate step exits 1 on `baseline-missing` — run the two commands as separate steps, never chained with `&&`)). Get approval before `upgrade --apply`. New constraints appear as `suggestions` — apply them with `add`, not `init`. For `merge` sidecars, help the owner merge each `<path>.new` into `<path>` and only after approval run `resolve --apply` to record hashes and clean up sidecars (if an unmerged target is resolved, it removes only the sidecar and keeps the old baseline hash and `templateVersion` with a `plan.warnings` entry, so a later `upgrade` still merges rather than overwriting local edits).

## Guardrails

- Do not hand-edit `.harness/manifest.json`. It is generated metadata; use the CLI.
- Do not run `init` over an existing manifest. Use `add` to add constraints and `upgrade` to refresh catalog templates/commands.
- Do not run `upgrade --apply`, `add --apply`, `retire --apply`, or `baseline --apply` without showing the plan (including `notices`/`warnings`, `left`, or `missingPackages` as relevant) and getting approval.
- Do not run `resolve --apply` until the owner has merged each `.new` sidecar into its target and approved recording the result.
- Do not add new constraints automatically after a tool update. New constraints are suggestions until the owner selects them (`upgrade` never auto-adds `repo/agents-md`; a legacy six-constraint manifest with stored `preset: "minimal"` recomputes to `preset: "custom"` on `upgrade`/`add`/`retire`/`resolve` manifest writes — adopt it via `add --constraints repo/agents-md` if the owner wants it).
- Do not overwrite a generated file whose content differs from the manifest. The safe action is a merge sidecar and human review.
- Do not claim a check is verified because it exists. Run `selftest` and report the result.
- Do not silently install packages. Show the install command and ask.
- Do not use the tool to hide a quality problem behind a threshold change. Record the reason and owner for any threshold change.
- When reviewing a diff or explaining `audit`/CI results, never rely on a green CI run or `audit` 0 errors alone: locally modified `managed` configs produce only a `file-modified` warning in `audit`, untracked `seeded` configs may get no hash warning at all, and native `checkCommand` steps use the edited rules/thresholds and can still pass. Call out every diff change that relaxes gate configs/thresholds/check scripts/rule JSON or deletes/skips tests or loosens assertions separately to the owner, and treat acceptance as passing only after the owner's explicit approval.
- The TypeScript adapter supports `pnpm`, `npm`, `yarn`, and `bun`. Command prefixes fail fast on missing binaries: `pnpm exec`, `npx --no-install`, `yarn <bin>` (local binary, no auto-download), and `bunx --no-install`. CI install steps: yarn runs `corepack enable` then `yarn install --immutable` (`--frozen-lockfile` for Yarn 1 or missing `packageManager` spec); bun runs `oven-sh/setup-bun@v2` then `bun install --frozen-lockfile`. For Yarn Berry (`yarn@>=2`), tell the owner to use `nodeLinker: node-modules` in `.yarnrc.yml` (generated hook steps run bare `node scripts/...`, which does not load Yarn PnP). Generated lint/format configs ignore `.yarn` automatically so tracked `.yarn/releases` and `.yarn/sdks` do not fail checks.
- The first TypeScript slice pins TypeScript 6 for its compiler-API checks. Do not silently replace it with TypeScript 7 without updating that check.

## Design principles

- A constraint should name the failure it prevents, not only the tool it runs.
- Deterministic sensors should run early; expensive and semantic checks can run later.
- Every check, including standard lint/format/typecheck/test/coverage checks, needs a real negative fixture and a positive fixture: positive fixtures should include common legitimate alternatives to prevent false rejection, and negative fixtures should cover typical evasion variants.
- For legacy code with few blocking gates, prefer `report` mode (`--report`) or `ratchet` mode (`--ratchet`, supported for `ts/lint`, `ts/format`, `ts/typecheck`, `ts/no-empty-catch`, `ts/architecture`, `ts/no-explicit-any`) before `enforce`. With `ratchet`, after dependencies are installed propose `harness-kit baseline` (dry run, then `--apply`) to capture initial baselines. `baseline` is shrink-only for already-baselined constraints (it removes fixed fingerprints and never absorbs new violations); run it to tighten the baseline after fixing legacy debt. Never hand-edit baseline files or manifest hashes; if a recorded baseline is damaged, restore it from version control instead of deleting or re-capturing it.
- Keep hook stages fast. Put the full matrix in CI.
- Constraints that no longer prevent a unique failure mode should be retired, not kept for ceremony.
- Delivery principles vs host orchestration (boundary): harness-kit recommends an independent Planner → Generator → Evaluator workflow but does not provide, require, or verify host agent orchestration. For development tasks changing code, tests, templates, or generated behavior, recommend separate agents or independent execution contexts when the host supports them: Planner may be the main coordinating agent but does not implement; Generator makes one coherent change, adds appropriate regression tests, runs relevant checks, and reports actual results, and its self-checks are not independent acceptance; Evaluator is a fresh, independent, read-only agent uninvolved in planning or implementation that reviews the actual diff and execution evidence. Failed evaluation returns for rework and re-verification; criteria without evidence remain unverified rather than passed; never simulate role separation. If separate agents are unavailable, run applicable checks and explicitly report that independent evaluation was not performed. Do not impose JSON contracts, fixed commit-SHA handshakes, scoring fields, or round limits on target projects. Do not claim template text assertions, hooks, or CI create agents or prove independent agents ran.
