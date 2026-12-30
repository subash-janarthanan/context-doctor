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

| Feature | Free | Pro |
|---|---|---|
| Token heatmap, health summary, dashboard | ✅ | ✅ |
| Instruction-file linter + editor diagnostics | Top 3 findings by severity | Unlimited |
| Quick fixes for duplicate lines / stale paths | ✅ (on visible findings) | ✅ |
| Copy a "context pack" with a token total | ✅ | ✅ |
| Ignore-file generator and per-file Ignore button | — | ✅ |
| CI CLI (`context-doctor check`) | — | ✅ (add your own gate) |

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
