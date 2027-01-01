# Archived Features

These files are kept for recycling, but are not compiled or loaded by the bot (`tsconfig.json` only includes `src/`).

## Daily habit tracker submission + tokens/gacha
- `commands/habits-with-submit.ts` — the old `/habits` command including the `submit` and `config` subcommands (daily image proof, early/late windows, gacha roll, token balance embed).
- `commands/tokens.ts` — the old `/tokens view|spend|simulate` command.
- `services/gachaService.ts` — gacha rates, `rollTokens()`, and the animated roll.
- `services/habitDecisionService-with-proof.ts` — includes `verifyHabitTrackerProof` and the time-check decision prompt removed from the active habit system.
- `db/legacy_habit_tables.sql` — SQLite tables for submissions, tokens, spending, and submission windows. Existing databases may still contain these tables.

To restore: copy the files back into `src/`, re-add the SQL tables/index in `src/database/db.ts`, re-add the `handleSubmit`/`handleConfig` subcommands to `src/commands/habits.ts`, and register `tokens` naturally via the command loader.

## Command compaction (v3.6.0)
Original command files are preserved here for recycling after merging:
- `commands/session.ts` — old `/session finish|stop|break|task|upload|modify` (stop/break/modify are no longer registered; finish/task/upload became `/finish`, `/link`, `/upload`).
- `commands/config.ts` — includes the archived `/config session-policy` subcommand.
- `commands/accountability.ts`, `commands/lockdown.ts`, `commands/progress.ts`, `commands/stats.ts`, `commands/server-info.ts` — merged into `/status`.
- `commands/feature-flags.ts`, `commands/notion.ts` — merged into `/settings`.
- `commands/setup.ts`, `commands/calendar.ts` — merged into `/config`.
