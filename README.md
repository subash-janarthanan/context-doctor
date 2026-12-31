# Context Doctor

See what your repo costs in AI context tokens, and lint the instruction files that AI coding agents read
(`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md`, `.cursor/rules/*`).
Everything runs locally — no code leaves your machine.

> Token counts are **estimates** (~4 characters per token). Real counts vary by model.

## Features

The sidebar section **Context Doctor** (Explorer) and the status bar show, without being asked:

- **Health** of your AI instruction files (errors / warnings / hints), updated as you type and save.
- **Always-loaded context**: the estimated tokens your instruction files cost on *every* request, with each finding nested under its file. Click a finding to jump to the line.
- **Biggest files** not yet ignored, each with an **Ignore** button (appends to `.claudeignore` / `.cursorignore` / `.aiignore`).
- **Dashboard** (click the health row, the status bar item, or run *Context Doctor: Open Dashboard*).
- **Quick fixes** (lightbulb in the instruction file): remove a duplicate line, remove a stale path reference. Each edit shows a before/after preview first.
- **Instruction-drift PR checks**: compare committed Git snapshots, report newly broken path/script
  references, and generate reviewable patches without executing repository commands. See [Instruction drift](#instruction-drift).

| Feature | Free | Pro |
|---|---|---|
| Token heatmap, health summary, dashboard | ✅ | ✅ |
| Instruction-file linter + editor diagnostics | Top 3 findings by severity | Unlimited |
| Quick fixes for duplicate lines / stale paths | ✅ (on visible findings) | ✅ |
| Copy a "context pack" with a token total | ✅ | ✅ |
| Ignore-file generator and per-file Ignore button | — | ✅ |
| CI CLI (`context-doctor check`) | — | ✅ (add your own gate) |
| Instruction-drift CLI and GitHub Action | Available without a license gate | Available without a license gate |

Setting `contextDoctor.autoLint` (default on) controls re-linting while you edit.

**Free-tier limit.** Free users see the 3 most severe findings; the rest appear as "N more hidden, unlock with Pro".
The health summary still counts every finding, so it never reports "healthy" while findings are hidden.
The cap is `FREE_FINDING_CAP` in `src/core/analysis.ts`.
**Development mode** (F5 / Extension Development Host) is unlimited, detected through VS Code's extension mode,
so an installed build has no setting that bypasses the license.

## Develop

```powershell
npm install
npm run compile
npm run test:core     # smoke-tests the pure core modules
```

Press **F5** in VS Code to launch an Extension Development Host.

## Licensing (offline, signed keys)

```powershell
node tools/gen-keys.js                          # once; keep private-key.pem secret
# paste public-key.pem into PUBLIC_KEY_PEM in src/core/license.ts, then recompile
node tools/make-license.js buyer@example.com    # mint a key after a customer pays
```

Offline keys cannot be revoked. If you need revocation or seat limits, add an online check against your
payment provider's license API (see their current docs) and keep the signed key as an offline fallback.

## Publish checklist

1. Set `publisher` in `package.json` and add an icon, `LICENSE.txt` and a changelog.
2. Replace the placeholder public key (above).
3. `npm i -g @vscode/vsce`, then `vsce package` to build a `.vsix`; test it locally before `vsce publish`.
4. Create the payment product with a merchant of record and wire the "buy" link into the README and upsell.
5. State clearly in the listing that Pro features need a license key bought outside the Marketplace.

## CI usage

```powershell
node out/cli.js check . --max-instruction-tokens 4000 --max-total-tokens 500000
```

## Instruction drift

Detect instructions that become incorrect as a pull request changes the repository:

- Referenced files or directories that were deleted or moved, including references in otherwise
  unchanged instruction files.
- Newly introduced references to missing tracked paths.
- Missing npm, pnpm, and Yarn package scripts, including monorepo package scopes.
- Conservative patch suggestions for Git-detected renames and unambiguous script renames.
- Version-controlled exceptions with a reason, owner, and expiry date.

This is a static, local analysis. It does not call an AI service, run tests/builds from the analyzed
repository, install its dependencies, follow its symlinks, or change its checkout.
In CI, analysis runs on the runner; reports are stored in GitHub only when the workflow uploads them.
This release adds no subscription enforcement or hosted dashboard.

### Run locally

Requires Node.js 20+ and Git on PATH. Build with `npm run compile`, then:

```powershell
node out\cli.js drift . --base origin/main
node out\cli.js drift . --base origin/main --head HEAD --format json
node out\cli.js drift . --base origin/main --report-dir .\drift-reports
```

Commit the changes you want to analyze first. Uncommitted, staged, ignored, and untracked files are
not analyzed. The working tree does not need to match either revision.

`--base` is required. The analyzer compares the unique **merge base** of base and head against head,
not the latest target-branch tree. This avoids blaming a PR for unrelated target-branch changes.
Fetch full history first (`git fetch --unshallow` for a shallow clone). Invalid refs, unrelated
histories, ambiguous merge bases, malformed relevant JSON, and unreadable/oversized instruction
blobs fail explicitly rather than returning a clean result.

The output directory must not exist and its parent must exist. This prevents overwriting existing
reports or repository files. It contains:

| File | Purpose |
|---|---|
| `instruction-drift.json` | Versioned machine-readable findings, IDs, suggestions, exceptions and coverage notices |
| `instruction-drift.md` | Human-readable PR/job summary |
| `instruction-drift.patch` | Unified diff against the exact head commit; empty when there are no safe suggestions |

Output formats are `text` (default), `json`, `markdown`, and `github` (escaped workflow annotations).
Use `--annotation-prefix repository` when the repository is checked out in that workspace subfolder.

Exit codes:

- **0**: no new unsuppressed findings and no incomplete-analysis notices.
- **1**: new unsuppressed drift, or matching debt whose approved exception expired.
- **2**: invalid input, operational failure, or incomplete analysis such as an unresolved command scope.

Existing broken references are baseline debt, not new PR findings. IDs ignore line-number changes.
Renamed instruction files are matched using Git rename detection. The JSON report counts existing
findings separately. Unsupported command scopes are visible and block a passing check; they are
not silently treated as valid.

### References and package scopes

Drift discovery includes nested `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, legacy agent rule files,
`.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md`, and Markdown/MDC
files under `.cursor/rules`, `.claude/rules`, and `.windsurf/rules`. Vendored/generated directories
named `node_modules`, `vendor`, `.git`, `dist`, `out`, or `build` are excluded.
The existing editor linter retains its existing discovery behavior.

Paths are recognized in inline code, Markdown links, and plain slash-separated file references.
Explicit `./` and `../` paths resolve from the instruction file; other references may resolve from
the repository root or instruction directory. Windows separators, path line suffixes, and link
fragments are supported. Bare directory names are checked when they identify a known tracked
directory. URLs, absolute paths, globs, and references outside the repository are not checked.
Non-shell fenced examples are ignored.

Package commands are recognized in inline code, prose, and shell fences. Examples:

```text
npm run build
npm test
pnpm build
yarn run test
npm --prefix packages/web run build
pnpm --dir packages/web run build
yarn --cwd packages/web run build
npm run build --workspace @example/web
pnpm --filter @example/web run build
yarn workspace @example/web run build
cd packages/web && npm run build
```

Without an explicit scope, commands use the nearest tracked ancestor `package.json`.
Literal `cd` changes are tracked within shell fences and reset between fences. An exact workspace
name/directory must identify one tracked package; wildcard/multiple selectors and dynamic shell
directories are reported as incomplete analysis. Script arguments after `--` are not inspected.
Dependency installation commands are not treated as script invocations.

This is not a shell interpreter or full package-manager validator: multiline continuations, complex
shell control flow, workspace membership semantics, non-JavaScript build commands, configuration-key
renames, arbitrary prose architecture claims, and generated/untracked paths are not fully validated.
Make ambiguous commands explicit or remove non-actionable examples from instruction files.

### Review and apply a repair

Suggestions are intentionally conservative:

- File renames use Git's similarity-based rename evidence.
- Directory renames require all tracked descendants to map to one destination with the same suffixes.
- Script renames require exactly one newly added script with the identical command body.
- Deletions, ambiguous moves, and ambiguous script matches require manual review.

Nothing is auto-committed or applied. On a clean checkout of the reported head:

```powershell
git apply --check .\drift-reports\instruction-drift.patch
git apply .\drift-reports\instruction-drift.patch
```

Inspect the patch first, then run your normal validation and commit it. Identical script bodies
and Git rename similarity are evidence, not guarantees of identical intent.

### Approved exceptions

Add `.context-doctor.json` at the repository root:

```json
{
  "version": 1,
  "exceptions": [
    {
      "id": "COPY_24_CHARACTER_FINDING_ID_FROM_REPORT",
      "reason": "The referenced file is generated during deployment.",
      "owner": "platform-team",
      "expires": "2027-06-30"
    }
  ]
}
```

Replace the example ID with the exact 24-character hexadecimal finding ID. Unknown fields, duplicate
IDs, missing reasons/owners, and invalid dates are rejected. Expiry is inclusive through the stated
UTC date. Expired exceptions are listed and matching findings block the check, including existing debt.

**Approval comes from repository review, not from the owner text.** Only exceptions in the requested
base-branch commit are honored. A PR cannot suppress its own finding by editing its head configuration.
Merge an exception through a separate reviewed PR, then rerun the affected PR against the updated
base. Head configuration is still validated. Protect the exception file and workflow with CODEOWNERS
and required reviews; an `owner` string alone does not authenticate approval.

### GitHub Actions

The root [composite action](action.yml) builds the analyzer from its locked dependencies with lifecycle
scripts disabled. It emits annotations and a job summary, returns the CLI exit code, and exposes
`report-directory` and `exit-code` outputs. The repository's
[PR workflow](.github/workflows/instruction-drift.yml) exercises the action under review with read-only
permissions and no stored checkout credentials.

For another repository, use a **trusted full commit SHA containing this feature**, not a local action
from that repository's PR checkout. Replace `FULL_COMMIT_SHA` below after publishing this revision:

```yaml
name: Instruction drift
on: pull_request
permissions:
  contents: read
jobs:
  instruction-drift:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: subash-janarthanan/context-doctor@FULL_COMMIT_SHA
        id: drift
        with:
          base: ${{ github.event.pull_request.base.sha }}
          head: ${{ github.event.pull_request.head.sha }}
      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        if: ${{ always() && steps.drift.outputs.report-directory != '' }}
        with:
          name: instruction-drift
          path: ${{ steps.drift.outputs.report-directory }}
          if-no-files-found: warn
          retention-days: 14
```

Use `pull_request`, not `pull_request_target`; do not grant write permissions or expose secrets.
The consumer workflow does not build, install, or execute PR repository code. The analyzer itself is
trusted tooling and must be pinned. Reports may contain private paths, instruction text and patch
context: restrict artifact access and retention accordingly.

Enable this job as a required status check in branch protection. The workflow intentionally has no
instruction-only path filter: changing an implementation file can invalidate unchanged instructions.
It does not post comments, open repair PRs, push commits, or alter branch protection automatically.
