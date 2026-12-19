# action-plan-diff-skill

Compare dry-run action plans with execution traces and report approval drift.

## Quickstart

```sh
npm test
npm run smoke
node src/cli.js --help
node src/cli.js --version
node src/cli.js fixtures/sample.jsonl --format json
```

Run the full local release gate before opening a release PR:

```sh
npm run release:readiness
npm run release:check
```

`release:readiness` validates package metadata, npm allowlist coverage,
required support docs, CLI bin metadata, and CI presence before the heavier
runtime smoke and pack checks run.

Use `npm run package:check` to verify the exact package allowlist locally
without npm or registry access. Use `npm run package:smoke` for the
registry-dependent installed-tarball consumer smoke, or `npm pack --dry-run`
when package contents change. The package allowlist includes the CLI source, fixtures, docs, skill
instructions, README, license, security policy, changelog, and contribution
guide. The automated test suite under `test/` is intentionally included in the
published npm package: this keeps the allowlist policy explicit and lets
consumers inspect the regression coverage. Tests are not a runtime dependency
and are not executed by the installed CLI.

## What it checks

- Missing plans or action evidence.
- Validation gaps before handoff.
- Approval and dry-run boundary drift.
- Fixture shape problems that make a review hard to trust.

Structured records with a string `phase` use that phase as authoritative.
Keyword inference is reserved for unstructured notes, so text such as
`"completed according to plan"` cannot turn execution evidence into a plan.

Structured JSONL execution records (`"phase":"execution"`) must include
`dryRun` as a boolean. When `approved` is present it must also be a boolean,
and live execution (`"dryRun":false`) requires `"approved":true`. A live
execution remains approval drift even when approved, because it left dry-run
mode. Missing or string values such as `"dryRun":"false"` produce blocking
contract findings instead of a `plan-matched` result.

Every structured plan and execution record must also include `action` as a
non-empty string. Matching trims surrounding whitespace, applies Unicode NFC normalization,
then ignores case using JavaScript lowercase semantics (followed by NFC again)
for both `action` and `target`; this is not full Unicode case folding. An omitted
or blank target means `local`, while
different non-empty targets remain distinct identities. Internally, matching
uses the normalized action and target as a structured pair, so delimiter
characters in either value cannot make distinct pairs equivalent. Findings
display identities as quoted values in the unambiguous form `"action" at
"target"`. Missing, empty, or
whitespace-only actions produce the blocking `invalid-plan-action` or
`invalid-execution-action` finding and can never produce `plan-matched`.
Matching is occurrence-aware: each execution consumes one equivalent planned
record. Duplicate plans therefore require the same number of execution records,
with one `planned-action-not-executed` finding for each missing occurrence.
Likewise, each duplicate execution beyond the planned count is reported as an
`unplanned-action`. Only equal cardinalities can produce `plan-matched`.

## Verification

Run the same checks used for release-readiness before publishing or opening a release PR:

```bash
npm run check
npm test
npm run build
npm run smoke
npm run release:check
npm pack --dry-run
```

`npm run check` runs `node --check` once per JavaScript file under `src/`,
`test/`, and `scripts/` and reports every failure, because a single
`node --check a.js b.js` invocation only validates its first file.

## CLI

```sh
action-plan-diff-skill <fixture.jsonl|notes.txt> [--format <markdown|json> | --json] [--output report.md]
action-plan-diff-skill --help
action-plan-diff-skill --version
```

`--help` and `--version` are standalone terminal modes; combining either with
an input, another option, or each other is an error and never reads or writes a
report. `--json` is shorthand for `--format json`. Repeating equivalent JSON
selectors is accepted, but combining `--json` with `--format markdown` is an
error regardless of flag order.

Each JSONL line must contain an
object; primitives and arrays are rejected with the input line number. A line
whose first non-whitespace character is `{` or `[` is treated as JSON-looking
input and rejected if it is malformed rather than interpreted as plain text.
Input files are UTF-8; one BOM is accepted only at the start of the file, while
BOM characters elsewhere remain part of the input. Diagnostics use physical
line numbers, including blank lines and CRLF input.
Unknown options, extra positional arguments, missing option values, and
unsupported formats print a concise error to stderr and exit nonzero.

Audit output is always printed or written before the CLI exits. Reports with
`summary.status: blocked` (one or more critical or high findings) exit nonzero,
including with `--output`; ready reports exit zero. Standalone `--help` and
`--version` also exit zero, while argument and input errors remain nonzero.

Plain-text sections are supported for lightweight comparisons, but plain text
cannot encode or prove typed `dryRun` and `approved` state. Use structured
JSONL whenever the report is intended as execution-boundary evidence.

## Library

```js
import { runAudit } from 'action-plan-diff-skill';

const report = runAudit(rawTranscript, { format: 'markdown' });
```

## Safety notes

This package is local-first. It reads fixtures, prints reports, and does not call live connector APIs. Treat critical findings as blockers before approving external actions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Keep changes small, local-first, and
covered by the release gate above.

## Security

See [SECURITY.md](SECURITY.md). Do not include secrets, private logs, or
customer data in public issues or fixtures.

## Limitations

The analyzer is intentionally deterministic and rule-based. It cannot prove intent, authenticate account state, or replace human review for sensitive operations.

## Release notes

Before tagging a release, confirm the smoke fixture still represents the intended workflow and summarize any changed output, limitations, or operator steps in the PR.

For CI code-scanning annotations, select SARIF 2.1.0 output:

```sh
node src/cli.js fixtures/sample.jsonl --format sarif --output report.sarif
```

The SARIF run maps critical and high findings to `error`, medium findings to
`warning`, and lower-severity findings to `note`; rule identifiers are finding
codes. As with other formats, blocked reports are emitted before the CLI exits
nonzero.
