# Upgrade Protocol

## Inputs

- the project's `.harness/manifest.json`;
- the current catalog and template renderer;
- the current files on disk;
- the detected project facts and recorded package manager needed to render templates.

## Decision table

Rows are evaluated in this order (missing first, then template version, then ownership, then hash):

| Template version | Current file state | Ownership | Action |
| --- | --- | --- | --- |
| Any | Missing | Any | Record a `missing-file` notice; never silently recreate |
| Same or older | Present | Any | No file change and no notice |
| Newer | Present | `seeded` or `manual` | Record a `notify-only` notice; never replace |
| Newer | Hash matches manifest | `managed` | `update` (manifest always updates; file write skipped if bytes already match) |
| Newer | Hash differs from manifest, rendered content differs from current bytes | `managed` | `merge`; never overwrite |
| Newer | Hash differs from manifest, current bytes already equal rendered template | `managed` | No file change or sidecar; update manifest `sha256` and `templateVersion` |

New constraints available in the current catalog but absent from the manifest are reported under `suggestions`. They are never added by `upgrade`.

`planUpgrade` returns `notices`, `suggestions`, `changes`, and the updated `manifest` (when any file or manifest metadata would change).

## Constraints and wiring consistency

Upgrade never treats a new tool version as authority to change project decisions:

- constraint `mode` (`enforce` or `report`) and `stages` are preserved from the manifest;
- non-command metadata (`title`, `category`, `remediation`, `selftest`) refreshes from the catalog for known constraints;
- a catalog `checkCommand` change is only written into the updated manifest when every declared stage file is either being safely `update`d by the same plan or already runs the new command on disk;
- otherwise the old `checkCommand` is kept and a `constraint-update-deferred` notice is emitted, so applying the upgrade does not break `audit` wiring checks while `.new` sidecars remain unmerged.

Hooks and CI templates render from the final `updatedConstraints` list so updated hook/CI files always match the manifest's recorded commands.

## Plan

`harness-kit upgrade` is a dry run by default. It prints or serializes `{ plan, applied, selftest }` (or the plan in text). With `--apply`, it applies the plan through the same core `applyChangeSet` path used by `init`.

For a `merge`, apply writes `<path>.new` (and refuses preflight if `<path>.new` already exists). The original stays untouched. The manifest keeps the old file hash and template version until the merge is resolved with `resolve`.

With `--apply --selftest`, self-tests run only after a successful apply. Self-test results are included in the output, and any failing self-test makes the command exit non-zero. `--selftest` without `--apply` is a usage error.

## Merge resolution with `resolve`

Once the owner merges each `<path>.new` sidecar into `<path>`:

1. Run `harness-kit resolve` (dry run) to review the targets and template versions. Limit with `--path a,b` if desired; unknown paths or paths without a `.new` sidecar fail with `resolve-invalid`.
2. Run `harness-kit resolve --apply` after the owner approves. Apply preflights the expected manifest hash and sidecar hashes before writing anything, deletes only the resolved `.new` sidecars, updates manifest hashes/template versions as described below, and writes the manifest last through `applyChangeSet`.
3. A target is treated as merged only when its bytes match the sidecar or its `mtime` is at or after the sidecar's. Merged targets record their current `sha256` and advance `templateVersion` to the current catalog template version. Otherwise `resolve` leaves the target bytes untouched, keeps both the previous recorded baseline `sha256` and the old `templateVersion`, and adds an entry to `plan.warnings`, so `audit` still reports `template-update-available`. Keeping the old baseline hash ensures a subsequent `upgrade` compares against the old clean template rather than treating local edits as clean: an unmodified target is updated cleanly by a later `upgrade`, while a locally modified target gets a new `merge` sidecar instead of being overwritten.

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

- Change: `add` now fails preflight with `add-conflict` on missing non-`managed` stage files (previously warned and applied) and with `hooks-conflict` on any non-`.githooks` `core.hooksPath` when hooks are enabled, even if local hooks were already tracked (previously could overwrite `core.hooksPath`). `--adopt` now records the template's expected `mode`, so non-executable adopted hooks produce `file-mode-mismatch` warnings. Unmerged `resolve` keeps the old baseline `sha256` rather than adopting local modified bytes as clean. These tighten safety; existing manifests need no schema migration.
- Migration: if `add` reports `add-conflict` on a missing stage file, restore that file first and re-run `add` (wire manually where needed). If `add` reports `hooks-conflict`, pass `--no-hooks` to keep your existing `core.hooksPath` and wire the generated hooks explicitly, or repoint `core.hooksPath` before running without `--no-hooks`. If an adopted hook gains `file-mode-mismatch`, run `chmod +x <hook>` when it is meant to execute directly. Uncommitted merge work is unaffected.
- Verification: run `harness-kit add --constraints <ids>` (dry run, expect exit 0 once conflicts are resolved) and `harness-kit audit` (expect 0 errors and no unexpected `file-mode-mismatch` warnings).
