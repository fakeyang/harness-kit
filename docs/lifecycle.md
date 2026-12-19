# Constraint Lifecycle

## Design

Start from a failure mode, not from a tool list. A useful constraint names:

- the failure it prevents;
- the signal that would reveal the failure;
- where the signal runs;
- what the owner should do when it fires;
- how the tool proves that the check fires;
- what will make the constraint unnecessary.

The tool's catalog provides candidates and defaults. The agent interviews the project owner about recent rework, production defects, architecture rules, compatibility promises, and existing tooling. The project owner confirms the selection.

Design output is a plan, not a file mutation:

- selected constraints and why they apply;
- files and packages they need;
- execution stages;
- existing config conflicts;
- questions that remain unresolved.

## Generate

Generation is allowed only after the plan is accepted. It creates:

- native tool configs;
- project-owned checks and fixtures;
- hooks and CI steps;
- a manifest that records provenance.

When a tool config already exists, initialization refuses to replace it. The plan marks the conflict, and the agent must decide whether to adopt the existing config, add a separate config, or stop.

## Verify

Every constraint needs a positive and a negative fixture. The negative fixture must make the real check fail with the expected finding; the positive fixture must make it pass. Standard checks (lint, format, typecheck, test, coverage) and project-specific checks are both verified this way, using the same tool and configuration as the real command. Fixtures live under `.harness/fixtures/` and are excluded from normal project checks so intentionally broken inputs never fail the build; the selftest command opts them back in.

The negative check must match the expected finding in the output, not only a non-zero exit code. Otherwise a missing file, an ignored path, or a tool crash could masquerade as a passing negative test. `smoke` mode remains available for constraints whose failure cannot be reproduced cheaply, but it is reported separately and does not prove that the check can fail.

Self-testing runs the project's generated command, not a mock. The runner records the command, exit code, and a short output excerpt.

## Audit

Audit is read-only by default. It compares the manifest with the filesystem and reports:

- missing generated files;
- managed files modified outside the tool;
- constraints without a self-test;
- steps that are not wired into hooks or CI;
- templates that are older than the catalog;
- required packages that are not declared in `package.json`;
- hook installation state when Git is present.

Audit finding severities are `error`, `warning`, and `info`. Only errors make the audit command exit non-zero by default.

## Upgrade

An upgrade compares the manifest with the current catalog and produces a plan. It never treats a new tool version as authority to change project decisions:

- template fixes may be proposed for managed files;
- new constraints are suggestions, never automatic additions;
- modified files are not overwritten;
- seeded and manual files are never replaced;
- a schema migration must be explicit.

See [upgrade.md](upgrade.md) for the decision table.

## Retire

Retirement is the same plan-and-apply workflow:

1. The manifest and audit expose a candidate.
2. The owner confirms removal.
3. The tool removes only unmodified `managed` files that belong to the retired constraint.
4. Modified files are left in place and reported.
5. The manifest is updated last.

Retirement is not implemented in the first vertical slice. The manifest schema reserves the fields needed for it.
