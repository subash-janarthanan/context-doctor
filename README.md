# Context Doctor

See what your repo costs in AI context tokens, and lint the instruction files that AI coding agents read
(`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md`, `.cursor/rules/*`).
Everything runs locally — no code leaves your machine.

> Token counts are **estimates** (~4 characters per token). Real counts vary by model.

## Features

| Feature | Free | Pro |
|---|---|---|
| Token heatmap (top files and folders) in the Explorer | ✅ | ✅ |
| Copy a "context pack" with a token total | ✅ | ✅ |
| Instruction-file linter (too long, duplicates, contradictions, stale paths, vague rules) | 1 run/day | Unlimited |
| Ignore-file generator (`.claudeignore`, `.cursorignore`, `.aiignore`) | — | ✅ |
| CI CLI (`context-doctor check`) | — | ✅ (add your own gate) |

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
