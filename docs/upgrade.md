# Upgrade Protocol

## Inputs

- the project's `.harness/manifest.json`;
- the current catalog and template renderer;
- the current files on disk;
- the detected project facts and recorded package manager needed to render templates.

## Decision table

Rows are evaluated in this order (missing first, then template version, then ownership, then hash):

| Template version | Current file state                                                        | Ownership            | Action                                                                        |
| ---------------- | ------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------- |
| Any              | Missing                                                                   | Any                  | Record a `missing-file` notice; never silently recreate                       |
| Same or older    | Present                                                                   | Any                  | No file change and no notice                                                  |
| Newer            | Present                                                                   | `seeded` or `manual` | Record a `notify-only` notice; never replace                                  |
| Newer            | Hash matches manifest                                                     | `managed`            | `update` (manifest always updates; file write skipped if bytes already match) |
| Newer            | Hash differs from manifest, rendered content differs from current bytes   | `managed`            | `merge`; never overwrite                                                      |
| Newer            | Hash differs from manifest, current bytes already equal rendered template | `managed`            | No file change or sidecar; update manifest `sha256` and `templateVersion`     |

New constraints available in the current catalog but absent from the manifest are reported under `suggestions` (for example `repo/agents-md` for `minimal` projects initialized before it was added). They are never added by `upgrade`. `preset` is recomputed against the adapter's named preset definitions (`presets`), not against the full catalog size, so an existing `minimal` project remains `preset: "minimal"` after new opt-in constraints join the catalog.

`planUpgrade` returns `notices`, `suggestions`, `changes`, and the updated `manifest` (when any file or manifest metadata would change).

## Constraints and wiring consistency

Upgrade never treats a new tool version as authority to change project decisions:

- constraint `mode` (`enforce` or `report`) and `stages` are preserved from the manifest unless a mode change is explicitly requested via `upgrade --enforce` or `upgrade --report` (see below);
- non-command metadata (`title`, `category`, `remediation`, `selftest`) refreshes from the catalog for known constraints;
- a catalog `checkCommand` change is only written into the updated manifest when every declared stage file is either being safely `update`d by the same plan or already runs the new command on disk;
- otherwise the old `checkCommand` is kept and a `constraint-update-deferred` notice is emitted, so applying the upgrade does not break `audit` wiring checks while `.new` sidecars remain unmerged.

Hooks and CI templates render from the final `updatedConstraints` list so updated hook/CI files always match the manifest's recorded commands.

## Switching constraint modes (`--enforce` / `--report`)

`upgrade --enforce a,b` and `upgrade --report a,b` switch existing manifest constraints between `enforce` and `report` modes (`planUpgrade(root, { enforce, report })` at the API level). Both flags accept a comma-separated id list and dry-run by default; apply with `--apply`.

- Ids must already exist in `manifest.constraints` (otherwise `constraint-not-selected`), and an id cannot appear in both `--enforce` and `--report` (`invalid-mode-constraint` from `planUpgrade`, or a CLI usage error when parsing `upgrade`).
- `preset` is recomputed with the same `computePreset` rule as `add`/`retire` (a named preset such as `minimal` or `governance` when its constraint id set and catalog default modes match, otherwise `custom`).
- Constraints already wired on disk in the target mode across all declared stages update manifest `mode` directly without rewriting files.
- Clean managed stage files (tracked, present, `ownership: "managed"`, on-disk hash equal to manifest `sha256`, and no `.new` sidecar present) are rewritten cleanly (`update`) in the target mode (`enforce` removes `|| true` and `continue-on-error: true`; `report` adds them) and manifest `mode` is updated in the same apply. `manifest.files[].mode` executable bits are preserved.
- Because multiple constraints can share a stage file, mode decisions are made atomically per connected component of requesting constraints linked by shared stage paths:
  - If every stage path in the component is clean, all of them are cleanly rewritten and manifest modes are updated together.
  - Otherwise, if every stage path in the component is tracked, present, `managed`, has a known template, and has no existing `.new` sidecar, `upgrade` writes `.new` merge sidecars for all component stage paths rendered in their target modes (non-requesting constraints render in their manifest `mode`, except that a constraint with `pendingMode` renders in `pendingMode` on any stage file whose current on-disk bytes already wire `checkCommand` in `pendingMode`). Target files are left untouched on disk so manifest `mode` still matches them: requesting constraints keep `mode` unchanged and record `pendingMode`, files record `pendingMergeTargetSha256`, and a `mode-change-sidecar` notice explains the next step. Re-running the same mode `upgrade` while `.new` sidecars exist defers with `mode-change-deferred` until those sidecars are resolved.
  - All stage-file rewrites (`upgrade` clean rewrites and sidecars, `add` and `retire` stage re-renders) apply this per-file on-disk `pendingMode` preservation (via `hasActiveWiring` on current bytes, never `mtime`), so a later mode switch or `add`/`retire` on a shared stage cannot revert wiring that was already merged to `pendingMode`. While sidecars remain pending, resolve them (merge + `resolve --apply`) before running `add` (`add` refuses to rewrite any stage file with a `.new` sidecar via `add-conflict`) or `retire` (`retire` leaves files with conflicting `.new` sidecars untouched and reports a `merge-sidecar` notice to re-run after resolving).
  - `resolve --apply` promotes `pendingMode` to `mode` (and clears `pendingMode`) for a constraint once all of that constraint's stage files on disk actively run `checkCommand` in `pendingMode` (checked with the same mode-aware matcher as `audit`, never by file `mtime`). If only some stages have reached `pendingMode` wiring and other sidecars for its stages remain, `resolve` keeps `mode` and `pendingMode` and adds a `plan.warnings` entry (merging only some stage targets while keeping the old manifest mode can surface `wiring-not-found` in `audit` until the remaining sidecars are merged and resolved). If no sidecars for its stages remain and the stage files still do not all wire `pendingMode` (for example sidecars were resolved unmerged), `resolve` keeps the old `mode`, clears `pendingMode`, and adds a warning while leaving local target bytes untouched.
  - If any stage path in a component is missing, untracked, `manual`/`seeded`, or lacks a known template, or already has an unresolved `.new` sidecar, `upgrade` emits a `mode-change-deferred` notice and leaves that component's manifest `mode` unchanged and its stage files untouched.

`audit` reports a `report-mode` warning for every constraint still in `report` mode, reminding the owner to tighten it with `upgrade --enforce`. Warnings do not change the `audit` exit code (only errors do), so an `init --report` project audits with 0 errors and clears its warnings to 0 after switching to `enforce`.

## Plan

`harness-kit upgrade` is a dry run by default. It prints or serializes `{ plan, applied, selftest }` (or the plan in text). With `--apply`, it applies the plan through the same core `applyChangeSet` path used by `init`.

For a `merge`, apply writes `<path>.new` (and refuses preflight if `<path>.new` already exists). The original stays untouched. The manifest keeps the old file hash and template version until the merge is resolved with `resolve`.

With `--apply --selftest`, self-tests run only after a successful apply. Self-test results are included in the output, and any failing self-test makes the command exit non-zero. `--selftest` without `--apply` is a usage error.

## Merge resolution with `resolve`

Once the owner merges each `<path>.new` sidecar into `<path>`:

1. Run `harness-kit resolve` (dry run) to review the targets and template versions. Limit with `--path a,b` if desired; unknown paths or paths without a `.new` sidecar fail with `resolve-invalid`.
2. Run `harness-kit resolve --apply` after the owner approves. Apply preflights the expected manifest hash and sidecar hashes before writing anything, deletes only the resolved `.new` sidecars, updates manifest hashes/template versions as described below, clears `pendingMergeTargetSha256` on resolved entries, and writes the manifest last through `applyChangeSet`.
3. Merge detection uses content hashes only, never file timestamps. A target is treated as merged when its bytes equal the `.new` sidecar bytes, or when the manifest recorded `pendingMergeTargetSha256` for that sidecar and the target's current hash differs from both `pendingMergeTargetSha256` and the recorded baseline `sha256` (the owner edited the target to something other than the sidecar or the baseline, which covers non-identical manual merges). Merged targets record their current `sha256` and advance `templateVersion` to the current catalog template version. Otherwise — target unchanged since the sidecar was written, target restored to the recorded baseline bytes (for example via checkout), or a legacy sidecar — `resolve` leaves the target bytes untouched, keeps both the previous recorded baseline `sha256` and the old `templateVersion`, and adds an entry to `plan.warnings`, so `audit` still reports `template-update-available`. Keeping the old baseline hash ensures a subsequent `upgrade` compares against the old clean template rather than treating local edits as clean: a baseline-reverted target is cleanly `update`d by a later `upgrade`, while a locally modified target gets a new `merge` sidecar instead of being overwritten. `touch` or restoring identical bytes via checkout therefore never counts as a merge, even though the target `mtime` becomes newer.
4. Sidecars written before `pendingMergeTargetSha256` existed (or sidecars without that field in the manifest) have no recorded pre-merge target hash. For those, `resolve` only recognizes a merge when the target is byte-identical to the sidecar; otherwise it treats the target as unmerged with a `plan.warnings` entry. Re-run `upgrade` after such a `resolve` to generate a fresh sidecar that records `pendingMergeTargetSha256`. Note that `pendingMergeTargetSha256` compares hashes, not semantic diffs: changing target bytes to unrelated content after the sidecar is written still registers as content modification, so owner review in `resolve` dry-run and `plan.warnings` remains important.

After applying, `resolve` runs `audit` and includes the report in its result; it exits non-zero if `audit` still has errors. `audit` also reports unresolved sidecars as `merge-pending` warnings while they exist.

## Ordering

1. Validate every planned path, expected file/sidecar hash, and the expected manifest hash before writing.
2. Apply safe file updates, sidecar deletions, or merge sidecar creations.
3. Write the manifest last inside `applyChangeSet`.
4. Run self-tests only after a successful apply, when requested.

If a preflight check fails, no file is written.

## Schema migrations

`schemaVersion` belongs to the manifest format, not to the tool. If a newer tool does not understand an older schema, it must stop with an explicit message. It must not guess or partially migrate the manifest.

## Version reporting

The manifest records the generator version that last completed an apply (including metadata-only and resolve applies). Audit reports a newer template version on unmodified `managed` files as `template-update-available` (`warning`); for modified files upgrade proposes `merge` rather than overwriting.

## Behavior changes and migration (tool upgrades)

- Change: added opt-in constraint `repo/agents-md` and the `governance` preset (`--preset governance` on `plan`/`init`), which selects `repo/agents-md` and no extra npm packages. Default `minimal` still selects only the six `ts/*` constraints. `StackAdapter` now has `presets` and `catalogConstraints(facts)` so `buildPlan(facts)` returns default `minimal` selection while catalog lookup uses `catalogConstraints`. `--preset` combined with `--constraints`/`--exclude` now fails with `preset-selection-conflict` (`unsupported-preset` for unknown presets other than the supported `minimal`/`governance` names, previously any non-`minimal` preset was rejected with `unsupported-preset`). Plan/init `installCommand` is `null` when `requiredPackages` is empty. `upgrade` on existing `minimal` projects suggests `repo/agents-md` without adding it. Preset labels are now computed by matching a preset's constraint id set plus catalog default modes (`computePreset`), so explicitly passing all six `minimal` ids via `--constraints` labels `minimal` rather than `custom` (and `governance` ids at default modes label `governance`).
- Migration: no action is required for existing projects; `repo/agents-md` is opt-in via `add --constraints repo/agents-md` (or `init --preset governance` on new projects). If you add it to a project that already has `AGENTS.md`, `add` skips generating it as `seeded`, and the generated `node scripts/check-agents-md.mjs` check (wired into `pre-push` and `ci`) requires that existing `AGENTS.md` to contain non-empty `## Commands` and `## Conventions` sections and be at most 150 lines — `selftest` and `audit` can pass while this real check fails until `AGENTS.md` satisfies those rules. Remove `--preset` when combining with `--constraints` or `--exclude` if you previously passed `--preset minimal` alongside subset flags.
- Verification: run `harness-kit init --preset governance` on a clean project, then `harness-kit selftest --constraints repo/agents-md` (expect PASS) and `harness-kit audit` (expect 0 errors, 0 warnings); for `add` on an existing project run `node scripts/check-agents-md.mjs` to verify the existing `AGENTS.md` content passes.

- Change: `upgrade` now accepts `--report <ids>` and `--enforce <ids>` to switch existing manifest constraints between `report` and `enforce` modes (clean stage files are rewritten in place, locally modified stage files receive `.new` sidecars and finish through merge + `resolve --apply` via constraint `pendingMode`, and blocked/manual stage files defer with notices). `audit` now emits a `report-mode` warning per constraint still in `report` mode, and `init --report` / `plan --report` now record `preset: "custom"` even when no `--constraints`/`--exclude` subset was passed (matching the documented preset rule). `pendingMode` is optional within `schemaVersion: 1`, so existing manifests need no schema migration.
- Migration: no action is required to keep current modes. After upgrading `harness-kit`, `audit` on projects with `report` constraints shows `report-mode` warnings until those constraints are switched with `harness-kit upgrade --enforce <ids> --apply` (or set back intentionally with `--report`). If `audit` previously expected 0 warnings on a project intentionally kept in `report` mode, filter or acknowledge the `report-mode` finding rather than hand-editing the manifest.
- Verification: run `harness-kit upgrade --enforce <ids>` (dry run, then `--apply`) followed by `harness-kit audit` (expect 0 errors and 0 `report-mode` warnings for the switched constraints).

- Change: `add` now fails preflight with `add-conflict` on missing non-`managed` stage files (previously warned and applied) and with `hooks-conflict` on any non-`.githooks` `core.hooksPath` when hooks are enabled, even if local hooks were already tracked (previously could overwrite `core.hooksPath`). At the API level, `AddPlan` records `installHooks` from `planAdd`, and `applyAdd` resolves hook-install intent as `options.installHooks ?? plan.installHooks ?? true` (so `applyAdd(planAdd(root, { ..., installHooks: false }))` never changes `core.hooksPath` or requires `{ installHooks: false }` to be repeated, while passing `{ installHooks: true }` to `applyAdd` explicitly overrides a `--no-hooks` plan). Only when `applyAdd` will install hooks does it preflight `core.hooksPath` before calling `applyChangeSet`, throwing `hooks-conflict` (`Git core.hooksPath is currently <path>; refusing to overwrite it with .githooks during add --apply...`) without writing files or the manifest if `core.hooksPath` is currently a non-`.githooks` path; `applyAdd` also does not mutate `plan` or `plan.manifest`. `--adopt` now records the template's expected `mode`, so non-executable adopted hooks produce `file-mode-mismatch` warnings. `resolve` now judges merges by content hashes against `pendingMergeTargetSha256` instead of `mtime`, and keeps the old baseline `sha256` and `templateVersion` on unmerged (unchanged or reverted-to-baseline) or legacy non-identical sidecars. These tighten safety; `pendingMergeTargetSha256` is optional within `schemaVersion: 1`, so existing manifests need no schema migration.
- Migration: if `add` reports `add-conflict` on a missing stage file, restore that file first and re-run `add` (wire manually where needed). If `add` reports `add-conflict` because a stage file it would rewrite has an unresolved `.new` sidecar (or if `retire` leaves a stage file untouched with a `merge-sidecar` notice for an existing conflicting `.new`), merge and run `harness-kit resolve --apply` first (or intentionally remove the stale sidecar), then re-run `add`/`retire`. If `add` or an API `applyAdd` call reports `hooks-conflict` (`Git core.hooksPath is currently ...; refusing to overwrite it with .githooks during add --apply`), pass `--no-hooks` (`installHooks: false` in `planAdd` or `applyAdd` API options) to keep your existing `core.hooksPath` and wire the generated hooks explicitly, or re-run `planAdd` after confirming `core.hooksPath` should be `.githooks`. If an adopted hook gains `file-mode-mismatch`, run `chmod +x <hook>` when it is meant to execute directly. For `.new` sidecars that `resolve` reports as unmerged (unchanged or reverted to baseline), either merge `.new` into the target before re-running `upgrade`/`resolve`, or run `harness-kit upgrade --apply` after resolving (for a reverted baseline target this cleanly updates it; for local edits or legacy sidecars re-run `upgrade --apply` to get a fresh recorded sidecar and merge it).
- Verification: run `harness-kit add --constraints <ids>` (dry run, expect exit 0 once conflicts are resolved), `harness-kit upgrade --apply` on a pending merge to record sidecar metadata, and `harness-kit audit` (expect 0 errors and no unexpected `file-mode-mismatch` warnings).
