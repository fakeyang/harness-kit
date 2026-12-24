# Harness Constraint Methodology

English | [简体中文](methodology.zh-CN.md)

This document explains the core model of `harness-kit`: how constraints are designed, generated, verified, audited, and upgraded as one closed loop, and why the invariants are shaped the way they are. For exact field schemas and CLI flags, see [manifest.md](manifest.md), [lifecycle.md](lifecycle.md), and [upgrade.md](upgrade.md); for code layering, see [architecture.md](architecture.md).

## 1. The problem being solved

An LLM coding agent is good at proposing plausible checks and writing config files. Left alone, it fails at three things over time:

1. **Generating gates that never fire.** A script that crashes on a missing file exits non-zero, a path that is accidentally ignored exits zero on bad input, and a smoke check that only exits zero is treated as verified.
2. **Overwriting project ownership.** Once generated files land in a repository, teams edit hooks, CI workflows, and lint configs. A later upgrade that blindly re-renders files destroys those edits or silently disconnects declared constraints from what CI actually runs.
3. **Failing to land on legacy codebases.** An immediate blocking gate on a project with 500 existing violations is rejected or bypassed. A permanently non-blocking gate (`|| true`) never protects anything.

`harness-kit` addresses these by separating **judgment** from **execution policy**:

- The **agent** interviews the owner, chooses candidate constraints from real failure modes, and explains trade-offs.
- The **CLI** is deterministic and model-free. It renders plans, computes file hashes, verifies fixtures, checks wiring, and produces structured JSON plans.
- The **target project** owns every generated file. Nothing imports or runs `harness-kit` at runtime; hooks and CI invoke native tools and small project-owned scripts directly.

## 2. Five core invariants

Everything else in the code is an implementation of five invariants.

### I1. Native-first, no rule engine and no runtime lock-in

A constraint is declarative metadata plus a native tool command, a project-owned check script, a tool config, or a plain template file (`ConstraintDefinition` in `src/core/types.ts`).

The metadata tells the tool what the constraint needs (`files`, `packages`, `stages`), how to run it (`checkCommand` as an argument array, never a shell string), how to prove it (`selftest`), and how to fix it (`remediation`). `harness-kit` does not interpret lint or type rules itself. If the tool disappears tomorrow, the generated scripts and hooks keep working.

### I2. Every gate must prove it can fail

`selftest.mode: "fixture"` requires `positiveArgs`, `negativeArgs`, and `negativeMustContain` (`src/app/selftest.ts`):

- The positive fixture must exit `0`.
- The negative fixture must exit non-zero **and** print `negativeMustContain` in stdout or stderr.

Matching output text is deliberate: a non-zero exit alone can come from a typo in a path or a compiler crash. `negativeMustContain` is matched against the **full** command output, not the 4,000-character display excerpt in `SelftestResult.checks[].output`.

Fixtures live under `.harness/fixtures/` and are excluded from normal lint/format/typecheck/test configs so intentionally broken inputs never fail normal project commands.

Two weaker modes are reported honestly rather than disguised as proof:

- `smoke` only proves `checkCommand` exits `0`; `audit` emits `selftest-smoke` (`info`).
- `file` (for `stages: []` pure-file constraints) only proves listed files exist, are non-whitespace regular files inside root, and parse as JSON for `.json` paths. `audit` emits `selftest-file` (`info`) to state plainly that file presence does not prove a business gate.

### I3. Tool intent and project ownership are reconciled by hashes, never by blind overwrites

Every tracked file in `manifest.files` records `ownership`, `sha256` (clean baseline hash), `templateId`, and `templateVersion`:

| Ownership | Meaning                                     | `init` / `add` when file already exists                                      | `upgrade` behavior                                                            |
| --------- | ------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `managed` | Generated, intended to track the template   | Refuse with conflict unless `--adopt` (which keeps bytes and marks `manual`) | `update` only when current hash equals baseline; otherwise write `<path>.new` |
| `seeded`  | Starting point, project-owned afterwards    | Skip and leave **untracked** on disk                                         | `notify-only` notice on newer template; never modify                          |
| `manual`  | Project-authored (or adopted via `--adopt`) | Adopted with current bytes/hash, left unchanged                              | `notify-only`; audit checks declared wiring if used in stages                 |

All mutations go through a two-phase flow (`src/core/change-set.ts`):

1. **Plan**: build a `ChangeSet` (`create` / `update` / `merge` / `delete` / `skip` entries plus the next manifest and `expectedManifestHash`). Nothing touches disk. Use cases in `src/app/` never write project files directly.
2. **Apply**: preflight every output path and `expectedHash`, validate the manifest with `validateManifest`, then write files (`<path>.new` for `merge`) with atomic rename and write `manifest.json` **last**.

Writing the manifest last matters because it is the commit point: a manifest hash is only recorded as clean once the corresponding target content actually reached disk.

### I4. The manifest states intent; disk wiring is the truth

`audit` (`src/app/audit.ts`) never assumes a constraint is enforced because `manifest.constraints[].mode` says `enforce`. It checks `hasActiveWiring` (`src/app/wiring.ts`) against the actual bytes of `.githooks/pre-commit`, `.githooks/pre-push`, and `.github/workflows/ci.yml`:

- `enforce` requires the exact expected command line (or CI `run:` step) with no `|| true` and no `continue-on-error: true` (commented lines and trailing comments are ignored by the matcher).
- `report` requires `cmd || true` in shell hooks and `continue-on-error: true` on the CI step.

`checkCommand` in the manifest is always the **underlying check command**, even in `ratchet` mode. Mode-specific rendering and comparison use one shared function, `expectedWiringText` (`src/core/ratchet.ts`):

- `enforce` -> `checkCommand`
- `report` -> `checkCommand` with non-blocking wrappers on stage files
- `ratchet` -> `node scripts/harness-ratchet.mjs ... -- <checkCommand>`, blocking (the wrapper exits 1 only on new violations, invalid baselines, or tool crashes)

Because `checkCommand` never gets replaced by the wrapper string, switching `ratchet` back to `enforce` and running fixture self-tests never lose the underlying command.

For the same reason, `planUpgrade` only adopts a changed catalog `checkCommand` into the manifest if the stage files will run that command after apply (either cleanly updated in the same plan or already wired on disk). Otherwise it keeps the old `checkCommand` and emits `constraint-update-deferred` so the manifest never promises wiring that is stuck behind an unmerged `.new` sidecar.

### I5. Shared gate transitions are atomic per connected component

Multiple constraints can write to the same stage file (for example `ts/lint` and `ts/format` both write `.githooks/pre-commit`). Changing one constraint's `mode` while another stays put can produce inconsistent hook contents if only some files are updated.

`upgrade` (`--enforce`, `--report`, `--ratchet`) therefore groups requesting constraints into **connected components** linked by shared stage file paths (`src/app/upgrade.ts`):

- If **every** stage path in the component is clean (`managed`, unmodified hash, no `.new`), all of them are rewritten in place and manifest `mode` updates in the same apply.
- Otherwise, if all are safe to sidecar, **every** stage path in the component gets a `.new` sidecar rendered in the target mode. Requesting constraints keep `mode` unchanged and record `pendingMode`; target files and their baseline hashes stay untouched.
- If any stage path is missing, `manual`/`seeded`, or already has a conflicting `.new`, the whole component defers with a `mode-change-deferred` notice.

`resolve --apply` (`src/app/resolve.ts`) promotes `pendingMode` to `mode` only when **all** of that constraint's stages actively wire the expected command in `pendingMode` on disk. Partial merges keep `pendingMode` until the remaining sidecars are merged, or drop it with a warning if sidecars disappear without reaching that wiring. Re-renders in between preserve already-merged on-disk `pendingMode` lines per file via `constraintsForRenderedStageFile`, so editing a second constraint never silently reverts a half-merged first constraint.

## 3. Catalog, presets, and incremental lifecycle

The adapter exposes three layers:

- `catalogConstraints(facts)` — the **full** catalog of known constraints. `validateSelection`, `audit`, `add`, `retire`, and `upgrade` must read this layer so opt-in constraints are never misclassified as "removed from adapter" or unknown.
- `presets` (`minimal`, `governance`) — named id sets. `minimal` is the six `ts/*` constraints plus `repo/agents-md` (7 ids); `governance` is the unchanged four `repo/*` items. `repo/agents-md` is the only governance item in `minimal`: it adds zero npm packages and gives every default project an `AGENTS.md` workflow convention plus a deterministic section/line check, whereas the pure-file `repo/*` templates stay opt-in so default `minimal` does not accumulate file-only ceremony.
- `buildPlan(facts, selection)` — resolves `preset` / `constraints` / `exclude` / `report` / `ratchet` through `resolveSelection` (`src/core/selection.ts`), deduplicates needed `files` and `packages`, and computes the preset label with `computePreset`.

`computePreset` labels a selection `minimal` or `governance` only when its constraint **id set equals the preset's exact set** and **all constraint modes equal catalog default modes**; otherwise `custom`. Catalog growth outside the named presets therefore does not change an existing project's preset label, and mixed subsets from `add`/`retire` become `custom`. Changing a preset definition itself does affect recomputation: a legacy manifest holding the old six `minimal` ids is labelled `custom` the next time `preset` is recomputed (such as `upgrade`), while `upgrade` still never adds `repo/agents-md` automatically.

Incremental commands respect what is already on disk:

- `add` refuses (`add-conflict`) to rewrite locally modified, `manual`, or sidecar-pending stage files to wire new constraints — an unwired manifest entry is worse than a clear refusal.
- `retire` deletes only unmodified `managed` files exclusive to retired constraints. Shared files (e.g. `vitest.config.ts` used by both `ts/test` and `ts/coverage`), `seeded` files, and locally modified files stay on disk; `seeded`/modified leftovers are reported in `left` and removed from tracking. Needed stage files are re-rendered (cleanly or via `.new`).

## 4. Lifecycle state model

Two independent state machines interact in every command: **constraint mode** and **file merge state**.

### Constraint mode states

```text
catalog default (enforce) or --report / --ratchet
        |
        v
  manifest mode: enforce | report | ratchet
        |  upgrade --<mode> requested on existing constraint
        v
  [clean component?] --yes--> stage files rewritten + manifest.mode updated together
        |
       no
        v
  sidecars written (.new), manifest.mode unchanged, pendingMode = target
        |  owner merges .new into targets and runs resolve --apply
        v
  all stages wire pendingMode on disk? --yes--> mode = pendingMode, clear pendingMode
        |--no, sidecars remain--> keep mode and pendingMode
        |--no, sidecars gone----> keep old mode, clear pendingMode, emit warning
```

`audit` adds a `report-mode` **warning** while a constraint with stages stays in `report` (reminder to tighten, not an exit-code failure). `ratchet` without a valid baseline fails `audit` with **errors** and makes hooks fail closed.

### File merge states (`managed` files)

```text
clean (sha256(disk) == manifest.sha256, templateVersion == current)
  | catalog template version increases
  |-- hash matches baseline -> update in place (or skip write if bytes identical), advance version & sha256
  |-- hash differs -----------> write <path>.new, record pendingMergeTargetSha256, keep old sha256 & version
                                   |
                          owner edits target, runs resolve --apply
                                   |
            compare hashes (never mtime) of target, .new, baseline, pendingMergeTargetSha256
            |-- target == .new ----------------------------------> merged: record target sha256 & new version
            |-- target changed since pendingMergeTargetSha256 and
            |   differs from old baseline sha256 ----------------> merged (manual partial merge accepted)
            |-- unchanged / reverted to baseline / legacy -------> keep old sha256 & version + warning
```

The unmerged case still deletes the `.new` file after `resolve --apply`, leaving the target untouched. Because `sha256` stayed at the old baseline, a later `upgrade` still sees a locally modified target and proposes `merge` rather than overwriting it; a target restored to exact baseline bytes gets a clean `update`.

## 5. Ratchet and baseline invariants

For legacy projects, `ratchet` sits between `report` (non-blocking visibility) and `enforce` (all violations block):

- Baseline data lives in `.harness/ratchet-baseline.json` (`version: 1`, `{ constraints: { id: [{ hash, label }] } }`) and is **committed to git** for review.
- Manifest `baseline: { path, sha256 }` records what the last tool-managed `baseline --apply` wrote.
- Fingerprints form a **multiset** (sorted hashes with duplicates kept), so two identical errors on different lines of one file count as 2. `oxlint` and `tsc` hashes omit line numbers (code moving up/down in a file does not invalidate a baseline); `tsc` merges indented continuation lines into the message so different overload failures do not collide.
- Wrapper check passes iff for every hash, current count `<=` baseline count. Tool crashes, signal exits (`exitCode === null`), global `tsc` config errors (`error TS...` lines without coordinates), missing baselines, or hash mismatch with `manifest.baseline.sha256` all exit `1`.
- `baseline --apply` with `manifest.baseline` recorded is **shrink-only**: existing baseline entries are intersected (multiset) with current findings; current violations absent from the baseline are reported as `unabsorbedNew` and **never added**. Constraints already in manifest with ratchet mode but missing from an otherwise valid baseline file get their initial entry. Missing, invalid, or hash-mismatched recorded baseline files are rejected and must be restored from version control.
- When `manifest.baseline` is absent, `baseline --apply` captures initial entries purely from current tool output (ignoring any stale file on disk, which it overwrites via `ChangeSet`). Once no constraint has `mode` or `pendingMode` of `ratchet`, `upgrade`/`retire`/`resolve` remove `manifest.baseline` so leftover baseline files never cause false audit failures.

Manifest hashes here are local integrity metadata, not cryptographic signatures: they stop accidental edits and routine hand-patching, and forbid hand-editing the manifest by rule, but do not protect against a user deliberately rewriting both baseline and manifest hashes.

## 6. Worked end-to-end example

Suppose a legacy pnpm TypeScript repo has 40 existing Oxlint errors and the owner wants lint gating without blocking work immediately.

1. **Design (`inspect`, `plan`)**: Agent runs `inspect` and proposes `ts/lint` (`stages: ["pre-commit", "ci"]`, `packages: ["oxlint"]`). Owner confirms starting in `report` mode.
2. **Generate (`init`)**: `harness-kit init --constraints ts/lint --report ts/lint` generates `.oxlintrc.json`, lint fixtures, `.githooks/pre-commit` (`pnpm exec oxlint . || true`), CI (`continue-on-error: true`), and manifest (`preset: "custom"`).
3. **Verify (`selftest`, `audit`)**: `selftest` proves `oxlint` passes on `good.ts` and fails on `bad.ts` with `no-debugger`. `audit` has 0 errors and 1 `report-mode` warning. Note: `audit` warnings do not fail the command; only errors set exit code 1.
4. **Roll out then tighten (`upgrade --enforce`)**: After the team reviews noise, `harness-kit upgrade --enforce ts/lint` proposes clean rewrites removing `|| true` and `continue-on-error: true`. Owner applies with `--apply`.
5. **Local hook edit collides with mode switch**: Later the owner hand-edits `.githooks/pre-commit` to add a local env export, and someone runs `upgrade --report ts/lint`. Because the hook hash no longer matches manifest, `upgrade` leaves the hook untouched, writes `.githooks/pre-commit.new`, records `pendingMode: "report"` (and `pendingMergeTargetSha256`), and keeps `mode: "enforce"`. `audit` reports `file-modified` (for the locally edited hook) and `merge-pending` warnings here; `report-mode` only appears once `mode` itself becomes `"report"` (after `resolve --apply` promotes it), and `wiring-not-found` only appears if the on-disk hook fails `enforce` wiring — here it still runs the old enforce command, so no wiring error yet.
6. **Merge and resolve**: Owner merges `.new` into `.githooks/pre-commit` (keeping their env export and changing the lint line to `... || true`). CI gets its clean sidecar merged too. `resolve --apply` compares hashes, sees the targets differ from their pre-merge snapshots and from baseline, records the new target hashes, verifies both stages wire `|| true` on disk, promotes `mode` to `"report"`, clears `pendingMode`, and deletes the `.new` files.
7. **Template update vs local edit**: A later harness-kit release bumps `.oxlintrc.json` template version. `upgrade` checks the `.oxlintrc.json` hash: if the owner customized it, it proposes `merge` to `.oxlintrc.json.new` — never an overwrite. Only after `resolve` does `templateVersion` advance (when the merge was real).
8. **Legacy debt alternative**: Instead of step 2's `report` rollout, owner can choose `init --constraints ts/lint --ratchet ts/lint`, run the suggested package install, then `harness-kit baseline --apply` to snapshot current fingerprints. Hook runs the wrapper and blocks any new lint error while tolerating the 40 baseline ones. Each month the team fixes old errors and runs `baseline --apply` to shrink the baseline; when it reaches 0 they switch with `upgrade --enforce ts/lint --apply` (which also clears `manifest.baseline`).

## 7. Deliberate trade-offs and rejected alternatives

- **Why no constraint DSL or rule interpreter?** A DSL re-creates every native tool badly and locks projects to harness-kit. Native-first limits what the tool can express generically, but every generated check is a normal repo script anyone can read and run.
- **Why does `upgrade` never add new constraints automatically?** Constraints change a project's build contract and package requirements. New catalog entries are opt-in `suggestions` applied through `add`, so adopting a new tool release never silently adds CI steps.
- **Why are `seeded` files skipped untracked instead of tracked and merged?** Files like `tsconfig.json` and `AGENTS.md` belong entirely to the project from day one. Tracking them as `seeded` when already present would make `audit` report them missing from tracking or tempt future overwrites. Pure-file constraints mitigate this for `selftest` by checking declared `selftest.files` paths on disk even when untracked — though for `repo/agents-md` the hook/CI check script itself validates sections at runtime. (Trade-off: untracked skipped `seeded` files get no template version notices.)
- **Why `pendingMode` instead of updating `manifest.mode` as soon as sidecars are written?** Updating `mode` early would make the manifest claim report/enforce semantics while unmerged target files still run the old mode, causing `audit` `wiring-not-found` and misleading owners. The cost is more state (`pendingMode` + `pendingMergeTargetSha256`) and `constraintsForRenderedStageFile` bookkeeping; that complexity buys truthful manifests during partial merges.
- **Why strict shrink-only baselines instead of letting `baseline --apply` refresh to current findings every time?** Re-capturing current findings into an existing baseline would let anyone silence new violations simply by running `baseline --apply`, turning ratchet into manual baseline churn. Shrink-only means the only way to reduce baseline entries is to actually remove the underlying violations. Initial capture happens only once per ratchet adoption (until all ratchet modes are exited and `manifest.baseline` is cleared).
- **Why pure functions for selection, wiring text, and ratchet comparison?** `selection.ts` and `ratchet.ts` pure helpers are shared by templates, `upgrade`, `resolve`, `audit`, and `baseline` so every consumer renders and checks the exact same command string. The remaining risk is process size: orchestration logic in `upgrade.ts` and `retire.ts` is large and procedural, relying on regression tests and independent review to keep invariants intact rather than living in one small state-machine reducer.

- **Why does `ts/playwright-evaluation` keep browser install and webServer outside the generator, and how does its evidence relate to `repo/sprint-contract`?** Playwright browser automation is heavy and environment-specific: `@playwright/test` from npm does not ship browser binaries, downloading Chromium (and Linux OS packages with `--with-deps`) is a large network/system mutation that needs owner consent, and each product app has its own startup command and base URL. Putting `ts/playwright-evaluation` in default `minimal` or wiring it into hooks/CI would silently impose browser downloads and block commits on an app server that harness-kit cannot know how to start. So it is opt-in with `stages: []` and no `webServer` in the seeded config; the selftest proves real browser execution using a self-contained local `node:http` fixture server and two real specs. Its output (pass/fail results, traces, screenshots) is raw browser evaluation evidence — `repo/sprint-contract` (or a human/Evaluator review) remains the place where that evidence is evaluated against a frozen contract's dimensions and thresholds, because a browser test exit code alone is not a product evaluation report.
- **Why is `repo/sprint-contract` opt-in and stage-less (`stages: []`) with a read-only JSON/hash check?** Sprint contracts and Evaluator evidence are valuable when a team adopts the three-agent delivery model, but many projects run linear workflows or custom CI where harness-kit should not inject default stages — keeping it out of `minimal`/`governance` and on `stages: []` avoids forcing workflow ceremony or rewiring hooks/CI (`add`/`retire` never touch stage files for it). Wiring `check-sprint-evidence.mjs` into `stages` would only check JSON self-consistency on commits anyway, so execution is left to an explicit command run (or project-owned CI job) rather than implied by file presence. Its check is deliberately limited to deterministic facts: schema shape, raw-byte SHA-256 binding between contract and evaluation, threshold math, id/prefix set matching, and exit-code fields. It never executes `contract.commands` — doing so inside a validator would be surprising side effects during verification — so like `selftest` vs a live gate it proves the recorded structure and consistency, not that commands actually ran or that evidence is honest. `commitSha` is format-only and agent independence cannot be proven by any file check (I2).
- **Why is the Planner/Generator/Evaluator delivery flow an instruction in `AGENTS.md`/`SKILL.md` rather than a harness gate, and why is it in default `minimal`?** Planner (the main agent) turns a short request into a high-level spec and frozen sprint contracts; Generator (a coding subagent) delivers one sprint at a time with tests and self-evaluation; Evaluator (an independent, read-only subagent that never edits source or mutates git) confirms testable behavior before coding and then accepts a fixed local commit SHA by reading the diff and running real checks (CLI, API, DB, or Playwright drivers as appropriate) against contract dimensions (`productDepth`, `functionality`, `visualDesign`, `codeQuality`) and hard thresholds, with rework capped at 2 rounds before Planner reports remaining disagreements to the user. That fixed-SHA sequencing (Generator self-evaluation -> main-agent local commit without push -> Evaluator fixed-SHA check -> rework commit and re-evaluation -> authorized push/PR) is a workflow convention for agents, not something hooks or CI can prove happened: a script can check a workflow heading or log string, but not that three genuinely independent agents participated. Encoding it as a fake mechanical gate would violate I2. Instead, `repo/agents-md` seeds a `## Product delivery workflow` section in new `AGENTS.md` files, `SKILL.md` states the convention, and harness-kit keeps `check-agents-md.mjs` limited to structural checks it can prove (`## Commands`, `## Conventions`, and line budget). Including `repo/agents-md` in default `minimal` (zero added npm packages) makes this convention standard for new projects without forcing it into legacy ones; the pure-file `repo/*` governance files stay opt-in outside `minimal` because they add templates rather than a deterministic project check. Because `AGENTS.md` is `seeded` and `upgrade` disposition is only `notify-only`, the `repo/agents-md` template version stays `1` to avoid unresolvable `template-update-available` warnings on existing projects.

## 8. Where each concern lives in code

| Concern                                                          | Location                                 |
| ---------------------------------------------------------------- | ---------------------------------------- |
| Metadata, ownership, mode, plan types                            | `src/core/types.ts`                      |
| Manifest schema validation and normalization                     | `src/core/manifest.ts`                   |
| Selection validation and preset label computation                | `src/core/selection.ts`                  |
| Two-phase preflight and apply, manifest last                     | `src/core/change-set.ts`                 |
| Path containment and atomic writes                               | `src/core/paths.ts`, `src/core/files.ts` |
| Mode-aware wiring matching                                       | `src/app/wiring.ts`                      |
| Ratchet command text, parsers, multiset compare, baseline format | `src/core/ratchet.ts`                    |
| Baseline capture / shrink-only use case                          | `src/app/baseline.ts`                    |
| Sidecar merge resolution and `pendingMode` promotion             | `src/app/resolve.ts`                     |
| Upgrade decision table, connected-component modes, notices       | `src/app/upgrade.ts`, `docs/upgrade.md`  |
| Incremental add / retire                                         | `src/app/add.ts`, `src/app/retire.ts`    |
| Full audit checks                                                | `src/app/audit.ts`                       |
| Agent interview, approval, and guardrail playbook                | `skills/harness-kit/SKILL.md`            |
