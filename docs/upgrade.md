# Upgrade Protocol

## Inputs

- the project's `.harness/manifest.json`;
- the current catalog and template renderer;
- the current files on disk;
- the detected project facts needed to render templates.

## Decision table

| Template version | Current file hash | Ownership | Action |
| --- | --- | --- | --- |
| Newer | Matches manifest | `managed` | `update` |
| Newer | Differs from manifest | `managed` | `merge`; never overwrite |
| Same or older | Any | Any | No file change |
| Any | Missing | Any | Report missing file; do not silently recreate |
| Any | Any | `seeded` or `manual` | Notify only |

New constraints introduced by a newer tool version are `suggest` actions. They require an explicit design and confirmation step. They are not applied by `upgrade`.

## Plan

`harness upgrade` is a dry run by default. It prints or serializes a plan. With `--apply`, it applies the plan through the same core `applyChangeSet` path used by `init`.

For a `merge`, apply writes `<path>.new`. The original stays untouched. The manifest keeps the old file hash and template version until the owner resolves the merge.

## Ordering

1. Validate every managed file's hash and every path before writing.
2. Apply safe file updates and create merge sidecars.
3. Run self-tests only after a successful apply, when requested.
4. Write the manifest last.

If a preflight check fails, no file is written.

## Schema migrations

`schemaVersion` belongs to the manifest format, not to the tool. If a newer tool does not understand an older schema, it must stop with an explicit message. It must not guess or partially migrate the manifest.

## Version reporting

The manifest records the generator version that last completed an apply. Audit reports a newer generator or template version as `info` or `warning`, depending on whether it is a safe update or requires a merge.
