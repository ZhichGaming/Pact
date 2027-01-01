# Pact Agent Instructions

## Project
- Discord bot (TypeScript, discord.js v14, SQLite) for habit contracts, voice tracking, and Google Calendar.
- Source: `src/` (`commands/`, `services/`, `events/`, `database/`, `utils/`, `types/`). Entry: `src/index.ts`.
- Build/typecheck: `npm run typecheck`; dev: `npm run dev`.

## Token-Efficient Workflow
- Search before reading. Use `ast-grep` for syntax-aware structural searches and symbol lookup, `rg` for fast text search, and `fd` for file discovery; then read only relevant ranges.
- Available tools: `ast-grep` (and `sg` alias), `rg`, `fd`, `git`. `ctags`/`tree-sitter` are not installed.
- Never dump lockfiles, `dist/`, `node_modules/`, minified assets, or large logs into context. They are excluded via `.gitignore` and `.ignore`.
- Use compact commands and avoid re-reading files already inspected this session.
- Keep responses and diffs concise; do not restate large unchanged code blocks.

## Configuration
- SoL-Pi config: `~/.pi/agent/sol-pi.json` (project override: `.pi/sol-pi.json`, trusted projects only). Schema `version: 1`.
- Lossless structural features only: `actionFusion: true`, `observationPack: true`, `evidencePreservingReducer: false`, `onlineContextCompact: false`, `cacheWriteReadRatio: 50.0` (DeepSeek cache-miss pricing ratio).
- Do not enable subagents or multi-agent swarms.
- RTK optimizer (`@estebanforge/pi-rtk-optimizer`) rewrites noisy shell commands automatically; keep using normal shell commands.

## Milestone Workflow
- When a major milestone is complete, write a brief Markdown handoff note (done, verification, open items, next step) and ask the user to manually reset the session. Do not reset or compact autonomously.
- When config files are saved or changed, remind the user to restart Pi so settings/extensions reload.

## Static Prompt Hygiene
- Keep this file under 150 lines and strictly static (no timestamps, session IDs, or dynamic state).
- Keep it at the top of the prompt context to preserve provider prefix caching.
