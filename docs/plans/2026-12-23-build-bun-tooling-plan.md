---
title: Migrate tooling, builds, integration tests, and daemon to global Bun 1.5 - Plan
type: build
date: 2026-12-23
topic: bun-migration
---

# Migrate tooling, builds, integration tests, and daemon to global Bun 1.5

## Goal

Move loki's tooling, bundler, tests, and daemon onto the machine's global Bun 1.5.0 installation. Only Electron's main process stays on Electron's embedded Node/CJS runtime.

## Decisions

1. **Global Bun (`packageManager: "bun@1.5.0"`)**: Removed `bun` from `devDependencies`/`trustedDependencies` and `esbuild` from `devDependencies`/`trustedDependencies`; set `engines` to `{ "bun": ">=1.5" }`.
2. **Repo scripts, hook, and CI**: Switched all repo scripts, `.githooks/pre-push`, `.github/actions/install/action.yml`, `.github/workflows/pr-title.yml`, `.github/workflows/ci.yml` (`mac-scope`), and `.github/workflows/release.yml` to Bun (`actions/setup-node` removed from CI install and release jobs).
3. **Linting (`bun lint`)**: `scripts/lint.ts` and `scripts/pre-push.ts` run two parallel `bun lint --no-script` passes (`--config .oxlintrc.json` and `--config eslint.config.mjs`) alongside `scripts/workflow-comments.ts`. Removed `oxlint-tsgolint` and `.oxlintrc.json`'s unsupported `"jsdoc"` plugin.
4. **Native `bun:sqlite` everywhere**: Replaced `node:sqlite` (which hit a Bun 1.5.0 bug throwing `ERR_SQLITE_ERROR` errcode 14 on `{ readOnly: true }` WAL-mode databases) with `bun:sqlite` in `daemon/kernel/bun-sqlite.ts`, `daemon/store-backup.ts`, `daemon/store-images.ts`, `mod/slack-session.ts`, `test/fixtures/slack.ts`, and `test-node/`. Added focused `daemon/bun.d.ts` instead of global `@types/bun` to avoid conflicting with DOM/Node `fetch`, `Event`, and `ReadableStream`.
5. **Bundling (`Bun.build`)**: Replaced `esbuild` with `Bun.build` in `scripts/build-mod.ts` (`target: "bun"`, `format: "esm"`), `scripts/build-desktop.ts` (`target: "node"`, `format: "cjs"`), `daemon/mods/files.ts`, and `test/build-mod.test.ts`.
6. **Tests (`bun test`)**: Replaced Vitest's runner and `vitest.config.ts` with `bunfig.toml` (`[test]` only — no `[fmt]`, preserving `.oxfmtrc.json` defaults). `vitest` stays only for TS declarations across the 353 files importing from `"vitest"`. `test:node` now runs all 60 integration tests on `bun test`.
7. **Desktop shell & ACP**: Replaced `desktop/node-search.ts` / `desktop/node-install.ts` with `desktop/bun-search.ts` / `desktop/bun-install.ts` (machine Bun 1.5+ discovery via `LOKI_BUN_BIN`, PATH, `~/.bun/bin`, Homebrew/Scoop; SHA-256 verified GitHub Releases installer on macOS/Windows; `bun.sh` command on Linux). `cliBinDirs` retains Node/nvm/Homebrew directories so user MCP servers using `node`/`npx` keep working. Claude Code ACP runs via `bunx`.
