# Pact Discord Bot

**Version:** 4.5.0

A Discord bot for habit contract tracking with voice channel focus monitoring, Google Calendar / Notion task linking, daily summaries, automated reminders, fleeting notes, accountability partners, lockdown mode, weekly productivity reviews, and an AI chatbot using the Flowmodoro framework.

## Key Features

- 🎯 **Habit Contract Tracking**: Monitor daily schedules and task commitments
- 🎤 **Voice Channel Monitoring**: Automatically track focus sessions when joining the configured focus voice channel
- 📋 **Session Logging**: Dedicated log channel with real-time session tracking, buttons, and summaries
- ✅ **Session Outcomes**: Mark sessions as finished (with optional proof image), stopped, or on break via buttons or `/finish`
- ⏰ **Smart Timeout System**: Pings users who leave without marking a session; auto-marks as timeout after 5 more minutes
- 🔗 **Task Linking**: Auto-links a session to the current/upcoming task, or link manually with `/link`
- 📅 **Google Calendar Integration**: Read-only calendar access; schedules reminders and detects same-day task changes
- 🗓️ **Notion Calendar Integration**: Connect a read-only Notion database per user; when connected, Notion replaces Google Calendar as the tracked task source
- 💡 **Voice Reminders**: Pings users 3–4 minutes after a scheduled task start (configurable) if they are not in the focus voice channel
- ⚖️ **Calendar Change Justifications**: Detects deleted/renamed/rescheduled Google tasks and asks users to explain changes with `/justify`
- 📊 **Daily Focus Summaries**: Per-user daily summary in a personal channel or private DMs with completed, unfinished, and missed tasks, calendar changes, and the day's accountability alert count
- 🗒️ **Fleeting Notes**: Personal notes with optional reminder dates; reminders are sent in DMs with clear/delay buttons
- 🧑‍🤝‍🧑 **Server Names & Threads**: Uses server display names/nicknames with REST fallback, supports AI member lookup, and supports threads for summaries, notifications, AI chat, and session log channels
- 🎯 **Custom Habit Tracker**: Per-user feature flag (`habitTrackingEnabled`) habit list with deadlines, streaks, optional proof-image verification, deterministic 5-minute grace, editing, and completion/removal by ID or name (with `/habits complete` autocomplete)
- 📈 **Weekly Productivity Reviews**: Once per week on a configurable weekday (Monday–Sunday, default Monday), delivered in the same place as the daily summary, includes weekly accountability alert counts, classifies productivity as improved / relatively unchanged / declined using configurable percentage or standard-deviation thresholds, with a graph for improvements
- 📝 **Weekly STOP / START / CONTINUE**: Included directly in the weekly productivity review with a button + form; requires at least one item per section, pings the next day if missing, and feeds back into the next review
- ⚙️ **Config Command**: `/config` combines bot configuration, server setup, and admin Google Calendar management (users can connect their own calendar in `/settings`)
- 🚩 **Feature Flags**: `/settings` page 2 lists and toggles **personal** features (habit tracker, voice reminders, justifications, weekly productivity reviews, self-regulation). Everything is **disabled by default**; each user opts in.
- 🤝 **Accountability Partners**: Managed from `/settings` → Accountability (page 3) with mutual partner links approved in DMs; invite/remove accepts Discord usernames, display names, mentions, or IDs with ambiguity feedback, plus configurable completion-rate, not-started, and habit-missed alerts
- 🔒 **Lockdown Mode**: Emergency productivity mode with stricter accountability thresholds for a set duration
- 🧑‍💼 **Server Info**: `/status` page 2 reports server details and the bot's permissions; `/status` page 1 also shows lockdown status
- ☕ **Flowmodoro Break System**: Short (20%) or long (60%) breaks based on focus time, plus custom durations and break-end pings
- 📈 **Progress & Statistics**: Today's task progress, paginated personal stats (streaks, averages, records, activity, total accountability alerts and alerts per active day) and global daily stats
- 🌐 **Per-User Timezones**: IANA timezone support for summaries, daily stats, habit cutoffs, calendar days, and `/session modify`
- 🗄️ **Database Logging**: SQLite database for sessions, breaks, reminders, calendar changes, habits, and settings
- 🤖 **AI Chatbot**: Ping the bot in any channel or thread and it replies using recent chat context and image attachments via OpenRouter; tools cover notes, productivity insights, daily summaries, progress, habits, accountability status, calendar tasks, and clearing focus session data or accountability alerts
- 🔐 **Admin Tools**: Server setup, calendar/Notion management, graceful shutdown, and centralized error logging
- ☕ **Hourly Break Reminder**: Reminds you after 1 hour of focus (reset by breaks), configurable on/off from `/settings`
- ⏪ **Timed-Out Session Review**: Starting a new session after a timeout asks whether to mark the old one finished, unfinished, or continue it
- 📬 **Per-Feature Notification Delivery**: each notification type (daily summary, break reminders, focus interface, calendar notices) can be delivered to a DM or a specific channel/thread; admins set the server default focus interface
- 💬 **DM Focus Interface**: join the focus voice channel to start a session; your `/settings` Focus interface route can deliver the session message and buttons to DMs instead of a channel
- 🛌 **Break Reasons**: optional flag that asks for and records a reason whenever you start a break
- 🗓️ **Reality Calendar**: separately linked calendar that receives an event (start/end, task name, break time + intervals and reasons) for valid focus sessions ending within the session policy (finished, stopped, or timed out)
- 🫀 **Prebuilt Habit — Heart Coherence**: toggleable when the habit tracker flag is on; at a set time, join a designated voice channel; the bot plays `assets/heart-coherence.mp3`; the habit completes when the mp3 ends or you leave the channel
- 🧹 **Prebuilt Habit — Environment Optimization**: toggleable when the habit tracker flag is on; upload example workspace photos + instructions; before a session you submit a new photo and the decision AI judges whether your environment is optimized
- 🧱 **Reliability**: WAL-mode SQLite with extra indexes and clean shutdown checkpoints, scheduler overlap guards, timer restoration for open sessions/breaks after restarts, and component-limit validation for Discord modals

> **Removed features:** The token/gacha system and daily `/habits submit` tracker were removed; the custom habit tracker is the active habit system. Their code is preserved in [`archive/`](archive/README.md) for future reuse.

## What's New in 4.5.0

- **Google Calendar button cleanup**: removed the duplicate Google Calendar setup button from `/config` page 1. The admin Google Calendar add/remove form stays on `/config` page 2 (Connections) for configuring other users.
- **User calendar setup in `/settings`**: `/settings` page 1 now has a **Google Calendar** button/modal so users can connect/disconnect their own calendar label, with ownership checks to prevent overwriting another user's label. Page 1 also lists the user's connected calendars.
- **Connections split**: `/config` → Connections shows everyone's Google Calendar and Notion connections; `/settings` manages the individual user's connections.
- **Version bumped** to 4.5.0.

## What's New in 4.4.1

- **Settings page order**: Accountability & Lockdown is now `/settings` page 3 (Integrations moved to page 4), and Stop Lockdown refreshes that page.
- **`/status` navigation fix**: Previous/Next buttons now use unique custom IDs on the two-page status view instead of colliding.
- **AI lockdown tools**: added `start_lockdown` (with duration, max 30 days) and `stop_lockdown` chatbot tools.
- **Version bumped** to 4.4.1.

## What's New in 4.4.0

- **Accountability interface moved**: the entire accountability/lockdown page (partners, invites/removal, settings, alerts, lockdown start/stop) moved from `/status` to `/settings` → Accountability (page 3). `/status` now has two pages and page 1 shows lockdown status.
- **Configurable weekly review day**: `/settings` → Summary & Productivity now accepts a weekly review day (Monday–Sunday, default Monday); weekly productivity reviews land on that user-local weekday at the summary time.
- **STOP / START / CONTINUE ping fix**: the next-day reminder now only marks a prompt as pinged after delivery succeeds, so a failed send is retried instead of silently lost.
- **Accountability alert metrics**: `/stats` shows total accountability alerts and alerts per active day; daily summaries include the day's alert count; weekly productivity reviews include last-7-days vs previous-7-days alert counts.
- **AI alert clearing**: new `clear_accountability_alerts` tool clears the user's alert history (optionally by date range).
- **Version bumped** to 4.4.0.

## What's New in 4.3.1

- **`/settings` deduplication**: removed the duplicate reminder/summary channel fields from **Basics** and the duplicate DM toggle from **Summary & Productivity**. **Delivery** is now the single place to set DM vs channel/thread for every notification feature (the permanent Delivery note on page 1 reflects the effective routes).
- **Bug fix**: Delivery updates are now validated for all fields before any route is saved, so an invalid channel no longer leaves a partially-applied update.
- **Docs/version**: README updated and version bumped to 4.3.1.

## What's New in 4.3.0

- **Focus channel deduplication**: removed the admin `Default focus interface` field from `/config`; focus interface (DM or channel) is configured per user in `/settings` → Delivery.
- **Voice channel editing fix**: modal prefills like `<#123456789>` now resolve correctly, so re-opening Heart coherence (or any channel field) keeps the existing channel instead of forcing you to re-enter its name. Both heart coherence and focus voice channel IDs are validated as voice channels.
- **Accountability alerts**: `/status` → Accountability now has an **Alerts** button with three explicit `true`/`false` fields (not-started, completion, habit missed) instead of the comma-separated alerts syntax.
- **New prebuilt habit — Next day prioritization**: toggleable under the Habit tracker flag. At the same time as the daily summary, the bot looks at tomorrow's calendar and sends a task picker asking for tomorrow's most important task (or a confirmation button when no tasks exist). The habit completion counts for the next day.
- Version bumped to 4.3.0.

## What's New in 4.2.0

- **Focus interface**: removed `/focus` and the `dmFocusEnabled` flag. Sessions always start by joining the configured focus voice channel; users choose DM or channel in `/settings` → Delivery → **Focus interface**, and admins set the server default in `/config`.
- **Habit tracker**: `/habits` is disabled while the Habit tracker flag is off. Heart coherence and environment optimization are now toggleable prebuilt habits under the Habit tracker flag (no separate flags); `/settings` page 2 has a prebuilt-habits dropdown.
- **Heart coherence mp3**: waits for voice connection readiness, checks Connect/Speak permissions, and reports playback/connection errors instead of failing silently.
- **Reality calendar**: removed the duplicate feature flag and enabled toggle (linked calendar ID is the switch). Events are skipped unless the session duration is within the session policy (`minMinutes`–`maxMinutes`), and break lines now show the time range, e.g. `Break between 12:43 to 12:51 (8m): reason`.
- **Google Calendar auth**: `/config` and `npm run setup:calendar` request `calendar.events`; missing scope now produces an actionable error. Users who authorized before this must re-run `npm run setup:calendar`, approve the new scope, and restart the bot.
- **Bug fix**: `/config` Previous/Next buttons no longer share the same custom ID when there are two pages.
- **Admin**: `adminUserId` can be set in `config.json` or via `/config`; README version bumped to 4.2.0.

## What's New in 4.1.1

- Interaction handling no longer cascades errors when Discord returns a transient failure (e.g. 503 on `deferReply`) or an expired interaction (`10062 Unknown interaction`): command and component handlers reply safely, expired-interaction errors are ignored by the error logger, and `/shutdown` still shuts the bot down even if its acknowledgement can't be delivered.
- Outdated `/settings` and `/config` forms opened before an upgrade now reply "form is outdated" instead of failing silently.
- Clearing the error-log admin in `/config` now also clears the in-memory admin until restart.

## What's New in 4.1.0

- `/prebuilt` was removed; prebuilt habit configuration now lives in `/settings` → **Feature Flags** (buttons appear when the heart coherence / environment optimization flags are on, and you add example photos by pressing **Add example photo** and sending the photo with optional instructions as the caption).
- `/settings` buttons were consolidated — each button edits a whole group in one form:
  - **Basics**: timezone and break reminder
  - **Summary & Productivity**: summary time, daily-summary DM, productivity mode/percent/stdev multiplier
  - **Delivery**: routes for all four notification features, including your focus interface (DM or channel)
  - **Integrations** page: single **Notion** form (connect or disconnect by leaving the database ID empty) and **Reality Calendar**
  - **Feature flags** are now one multi-select dropdown instead of ten toggle buttons
- `/config` was consolidated to two pages: **Server & Reminders** (reminder delay, admin, focus voice channel, session log channel, and an optional debug-summary recipient) and **AI Chatbot** forms on page 1, **Google Calendar** + **Calendar Auth** on the Connections page. The separate Send Debug Summary button is now a field in the Server & Reminders form.

## What's New in 4.0.0

- Focus timeout notification now points at real actions (`/finish` and the session log buttons) instead of the removed `/session` commands; other stale command references in user-facing copy were fixed too.
- Notification delivery is now configured per feature (daily summary, break reminders, session notices, calendar notices) as **DM** or a **channel/thread**, via `/settings` → **Notification Delivery**. The old "daily summary in DMs" flag is kept as the legacy default.
- **Focus interface**: sessions always start by joining the configured focus voice channel. Each user chooses in `/settings` → Delivery whether the session message and buttons go to a channel or DMs; admins set the server default in `/config`.
- **Break reasons** (`breakReasonsEnabled`): after choosing a break duration the bot asks why; your next message is stored on the break and shown in the reality calendar event.
- **Reality calendar**: link a separate calendar in `/settings` → **Reality Calendar** by entering its calendar ID (blank unlinks). Ended sessions (finished, stopped, or timed out) create an event titled with the session task, spanning the real start/end time, with focus duration, break time, break reasons, and completion type in the description.
- **Prebuilt habits** appear in `/habits` when their flag is on:
  - **Heart coherence**: toggleable prebuilt habit (requires the `habitTrackingEnabled` flag); configure via `/settings` → **Heart coherence** (join time, voice channel, mp3 toggle, join window; default 60 min). The bot joins the channel, plays the (renameable) `assets/heart-coherence.mp3` (override with `HEART_COHERENCE_MP3_PATH`), and marks the habit done when the mp3 ends or you leave.
  - **Environment optimization**: toggleable prebuilt habit (requires the `habitTrackingEnabled` flag); configure via `/settings` → **Environment** (mode: every session or first session of the day, photo window, default 10 min) and **Add example photo** (send a photo in your next message; the caption becomes the judge instructions; saved locally under `assets/env-examples/`). Before a session the bot asks for a photo; the decision AI compares it to your examples and marks the habit passed/failed. No photo within the window fails the habit for the day. Pending photo requests and example captures are stored in SQLite and survive restarts.
- Google OAuth now requests `calendar.events` scope for reality calendar events — re-run `npm run setup:calendar` once after upgrading.

## What's New in 3.10.0

- Hourly break reminder (default 1 hour) replaces the old 2-hour reminder; fixed overdue/stale-break scheduling, honors the per-user toggle, and refreshes when toggled from `/settings`.
- `/settings` page 1 now shows and toggles the break reminder on/off.
- Starting a session after a previous timeout prompts with **Finished / Unfinished / Continue** buttons so the timed-out session can be resolved instead of silently remaining a timeout.

## What's New in 3.9.0

- Accountability partner invite/remove accepts Discord names as well as IDs and explains ambiguous matches instead of picking arbitrarily.
- `/habits complete` now offers autocomplete for active habits.
- Modal inputs are length-safe (45-char labels, 4000-char values) and settings/config/status forms validate values with clear errors.
- All interaction replies use `MessageFlags.Ephemeral` instead of the deprecated `ephemeral` option.
- AI replies support configured fallback models if the primary model fails.
- Schedulers guard against overlapping runs and no longer keep the process alive on their own.
- Graceful shutdown handles `/shutdown`, `/config shutdown`, `SIGINT`, and `SIGTERM`, destroying the Discord client and checkpointing/closing SQLite cleanly.
- On startup, Pact restores break timers and session reminders/timeouts for sessions that were open when the bot stopped.
- SQLite enables foreign keys and adds indexes for habit completions, open breaks, accountability link status, and guild settings.

## Commands

Pact uses button/form interfaces for consolidated commands and keeps only non-overlapping one-word commands.

### Interfaces

- `/status [user]` - Multipage overview:
  - Page 1: today's progress and lockdown status
  - Page 2: server information and permissions
- `/config` - Admin interface:
  - Page 1: overview + **Server & Reminders** (reminder delay, error-log admin, focus voice channel, session log channel, optional debug-summary recipient), **AI Chatbot** (enabled, models, history, follow-ups)
  - Page 2: Connections — all users' Google Calendar and Notion listings, plus the admin Google Calendar add/remove form (for other users) and authorization link
- `/settings` - Personal multipage interface (consolidated buttons — each opens one form editing several related settings):
  - Page 1: overview + **Basics** (timezone and break reminder), **Summary & Productivity** (summary time, weekly review day, and productivity thresholds), **Delivery** (DM or channel/thread per notification feature, including daily summary DM/channel), **Google Calendar** (connect/disconnect your own calendar). Channel/thread fields accept names, `<#id>` mentions, or IDs.
  - Page 2: feature flags multi-select dropdown + prebuilt habit buttons when their flags are enabled (**Heart coherence**, **Environment**, **Add example photo**).
  - Page 3: **Accountability & Lockdown** — partners, pending invites, accountability settings/alerts, and start/stop lockdown buttons.
  - Page 4: **Integrations** — **Notion** (connect, or disconnect by leaving the database ID empty) and **Reality Calendar**.
- `/habits` - Habit tracker interface with add/edit/complete/remove buttons and forms
- `/notes` - Fleeting notes interface with add/edit/complete/delete/clear-completed buttons and forms

### Focus Sessions

- `/finish [image]` - Complete current session with optional proof
- `/upload image:<file>` - Add/replace screenshot for your most recent completed session
- `/link` - Link current session to a task from today (Notion or Google Calendar)
- `/justify reason:<text>` - Explain recent calendar task changes
- `/help` - Show commands and features

### Habit Commands

- `/habits` - Custom habit tracker (deadlines, streaks, optional proof); prebuilt habits appear here too
- `/notes` - Fleeting notes

### Other

- `/stats [user] [days]` - Focus statistics and session history (paginated)
- `/shutdown` - Gracefully shut down the bot (admin only)
- `/help` - Show commands and features

The habit tracker is a per-user feature flag (`habitTrackingEnabled`), disabled by default. Enable it in `/settings` → Feature Flags.

## Installation

### Prerequisites

- Node.js 18.x or higher
- npm
- Discord Bot Token
- OpenRouter API key (required for the AI chatbot and optional habit proof verification)
- Google Calendar API credentials and/or a Notion integration token (optional, for task tracking)

### Setup Steps

1. **Clone and install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**

   Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```

   ```env
   DISCORD_TOKEN=your_discord_bot_token
   DISCORD_CLIENT_ID=your_client_id
   DATABASE_PATH=./database.sqlite

   # Required for the AI chatbot
   OPENROUTER_API_KEY=your_openrouter_api_key

   # Optional: Notion read-only calendar (database must be shared with the integration)
   NOTION_API_TOKEN=your_notion_integration_token

   # Optional: deploy commands instantly to one server
   # DISCORD_GUILD_ID=your_test_server_guild_id
   ```

3. **Build the TypeScript code:**
   ```bash
   npm run build
   ```

4. **Deploy slash commands:**
   ```bash
   npm run deploy
   ```

5. **Start the bot:**
   ```bash
   npm start
   ```

   For development: `npm run dev`.

6. **Configure in Discord:**
   ```text
   /config
   ```
   Use the `/config` interface to set the focus voice channel and log channel. The bot supports multiple servers. Users should open `/settings` to set their timezone, channels, notification delivery, and feature flags.

   **Optional, for heart coherence audio:** voice playback uses `@discordjs/voice`, `opusscript`, and `ffmpeg-static`. If npm blocks install scripts, run `npm install-scripts approve ffmpeg-static` (or provide a system `ffmpeg`).

## How It Works

### Focus Session Workflow

1. **Join Voice Channel** - Bot logs session start in the log channel with buttons: Finished ✅ | Break ☕ | Stop ⏹️
2. **Task Linking** - Auto-links the current, upcoming (within 15 minutes), or most recent unfinished task from Notion (if connected) or Google Calendar
3. **Break Timer** - Flowmodoro breaks (20% or 60% of focus time, or custom) with return tracking
4. **Timeout** - Leaving the focus channel without finishing triggers a warning, then a timeout after 5 more minutes. Starting a new session after a timeout asks whether to mark the previous session finished, unfinished, or continue it
5. **Completion** - Finish/stop via the session message buttons or `/finish`; optional proof can be uploaded
6. **Reality Calendar** - When a session ends (finished, stopped, or timed out) and the reality calendar is linked + enabled, an event is created with the task name as title, the real start/end times, and duration/break details (including break reasons and completion type) in the description

Sessions shorter than **10 minutes** or longer than **5 hours** are deleted and excluded from stats (configurable via `sessionPolicy`).

### Daily Summaries & Notifications

- Daily summary at the configured time with focus time, breaks, completed/unfinished/missed tasks, and calendar changes
- Page 2 includes a 7-day tracking chart
- Delivery is per notification feature (`daily_summary`, `break_reminder`, `session`, `calendar`): set each to `dm` or a channel/thread in `/settings` → **Notification Delivery**. Unset features fall back to the legacy summary-DM/channel settings

### Fleeting Notes

- `/notes add` accepts optional reminders (`in 2h`, `tomorrow 09:00`, `2026-01-02 18:30`, ISO timestamps)
- Reminders arrive as a private DM with Clear and Delay (1h/1d/3d/1w) buttons
- `/notes list` posts a visible compiled list sorted by priority
- Note ID options use autocomplete so you can pick a note by content without checking IDs

### Prebuilt Habits

Prebuilt habits require the **Habit tracker** feature flag (`habitTrackingEnabled`). When it is on, toggle each prebuilt habit on/off in the prebuilt habits dropdown on `/settings` page 2. Enabled ones appear in `/habits` and are tracked automatically (they cannot be completed manually), and their configuration buttons appear on the same page.

**Heart coherence**
- **Heart coherence** button in `/settings` sets the join time, designated voice channel, mp3 toggle, and the join window in minutes (default 60)
- At the join time the bot reminds you to join the channel (once per day, within the join window)
- When you join, the bot joins the channel and plays `assets/heart-coherence.mp3` (rename/replace that file or set `HEART_COHERENCE_MP3_PATH`). If mp3 playback is off, or the mp3 file is missing, the habit completes on join
- The habit is marked done when the mp3 finishes or you leave the voice channel
- Being within 5 minutes of the join time counts as on time; joining later counts as late; joining after the window closes is ignored

**Next day prioritization**
- Toggleable prebuilt habit; no setup needed
- When the daily summary is sent, the bot also sends a message with tomorrow's tasks from your calendar/Notion and a select menu to pick the most important one
- If no tasks are scheduled tomorrow, it asks for a confirmation button instead
- The completion is recorded for the next day (the day being planned)

**Environment optimization**
- **Add example photo** button in `/settings`: send a photo in your next message (saved to `assets/env-examples/`, repeat for multiple environments); your message text becomes the judge AI instructions (e.g. "water bottle nearby, no phones visible"). Type `cancel` to stop. **Environment** button configures the mode and window
- **Environment** button → `Clear example photos: true` removes example photos (and their local files); the habit is skipped while no examples exist
- Before a session starts the bot asks for a photo. Submit an image within the window; the decision AI compares it to your examples/instructions and marks the habit passed or failed for the day. No photo in time fails the habit for the day
- Pending photo requests are stored in `pending_env_photos`, so restarts keep the deadline and still fail the habit on expiry

### Custom Habit Tracker

- Per-user, per-server toggle in `/settings` → Feature Flags (`habitTrackingEnabled`); disabled `/habits` replies as disabled and does nothing
- Optional per-habit deadline in the user's timezone with a deterministic 5-minute grace window
- Optional proof image sent to the decision model for validation (fails open if the model is unavailable)
- Duplicate active names are rejected; `/habits edit` updates name, description, or deadline (`none` clears it)
- Complete or remove by ID (with autocomplete) or exact name
- The habit scheduler processes missed days at day rollover in each user's timezone

### Weekly Productivity Reviews & Self-Regulation

Once per week on the configured weekday (Monday–Sunday, default Monday) at the user's summary time (or 20:00 local), the bot compares the last 7 days with the previous 7 days and delivers the review in the **same place as the daily summary** (private DMs when enabled, otherwise the configured channel or thread). Set the day in `/settings` → Summary & Productivity:

- Metrics include total focus minutes, average session length, session count, active days, and accountability alerts (last 7 days vs previous 7 days)
- Classification uses total focus-minute change vs. a neutral band:
  - **Percent mode (default):** ±10% of the average weekly total focus minutes, configurable in `/settings` → Summary & Productivity
  - **Stdev mode:** `stdev_multiplier × standard deviation` of daily focus minutes across the 14-day window
- **Improved** → green review with a 14-day graph
- **Relatively unchanged** → amber review for changes within the neutral band
- **Declined** → red review with focus reminder/lockdown suggestion for the user, plus a focus reminder to accountability partners
- Previous STOP / START / CONTINUE plans are reviewed with reflection questions, especially after a decline

**STOP / START / CONTINUE (inside the weekly review):**
- The weekly review contains a **Set STOP / START / CONTINUE** button that opens a form pre-filled with the previous plan
- Each of STOP, START, and CONTINUE requires at least one element; incomplete submissions are rejected
- If no plan is submitted by the next day, the bot pings the user in the same place as the daily summary, with the same button
- Off by default; enable it for yourself in `/settings` → Feature Flags
- No separate `/weekly` command is needed

### Accountability & Lockdown

- Accountability links are mutual and require DM approval
- Checks use the user's timezone and Notion/Google Calendar tasks:
  - **Not started** after the scheduled start + grace period
  - **Completion rate** below threshold at the daily check time
  - **Habit missed** (optional) when active custom habits with deadlines are not completed after deadline + 5 minutes
- Alerts go to the user and all accepted accountability partners, deduplicated per task/day
- Alert history is retained for `/stats` (total alerts and alerts per active day), daily summaries (today's alerts), and weekly reviews (weekly alerts)
- Accountability settings, partner invites, and lockdown controls live in `/settings` → Accountability (page 3)
- Lockdown forces 100% completion, 1-minute grace, and `[LOCKDOWN]` alerts; expires automatically

### AI Chatbot

Ping the bot in any channel or thread. It reads recent channel history and image attachments from the trigger message.

**AI task tools:** `add_fleeting_note`, `list_fleeting_notes`, `clear_fleeting_notes`, `update_fleeting_note`, `get_productivity_insights`, `get_focus_progress`, `get_today_calendar_tasks`, `get_upcoming_calendar_tasks`, `get_daily_summary`, `get_habit_insights`, `find_server_members` (look up server display names/usernames/IDs), `get_accountability_status` (includes partner display names), `start_lockdown` (start for a duration), `stop_lockdown` (end active lockdown), `clear_accountability_alerts` (clears accountability alert history, optionally by date range), `clear_session_data` (deletes the user's sessions/breaks/reminders, optionally within a date range; full clears also reset weekly review state), `add_habit`, `list_habits`, `complete_habit`, `remove_habit`. All tools are user-scoped.

- The bot reads this README as documentation context
- Chat history is read on demand from Discord, not stored
- Replies split at 2000 characters; mentions in AI output are disabled

### Google Calendar Integration

1. Create a project in the [Google Cloud Console](https://console.cloud.google.com/)
2. Enable the Google Calendar API
3. Create OAuth 2.0 credentials (Desktop app)
4. Download credentials and save as `credentials.json` in the project root (or set `GOOGLE_CREDENTIALS_PATH`)
5. Run `npm run setup:calendar` (or `npm run setup:calendar -- <code>`) and save `token.json` (or set `GOOGLE_TOKEN_PATH`). The token needs both `calendar.readonly` and `calendar.events` (the events scope is used by the reality calendar) — re-run setup after upgrading from 3.x
6. In Discord: connect your calendar from `/settings` → **Google Calendar** (page 1), or admins can manage any user's calendar from `/config` → Connections → **Google Calendar** (page 2).

**Reality calendar:** link a separate calendar in `/settings` → **Reality Calendar** by entering its calendar ID (blank unlinks). Linking activates it; it is independent of the task calendars and only receives finished focus sessions as events.

For each linked calendar the bot checks today's events every minute (user timezone), schedules voice reminders, pings users not in the focus channel, detects same-day deletions/renames/reschedules for justifications, and tracks task outcomes. Tasks from Notion replace Google Calendar tasks for users who connect Notion.

### Notion Calendar Integration (read-only)

1. Create a Notion integration with read content capability and copy its token
2. Add `NOTION_API_TOKEN=<token>` to `.env`
3. Share your Notion database with the integration
4. In Discord: connect your database from `/settings` → Notion

The bot auto-detects the title and date properties (override with `date_property` / `title_property`), queries pages read-only, and uses them as the user's tracked tasks for session linking, `/session task`, `/progress`, daily summaries, accountability, heatmaps, and AI calendar tools. Disconnect the Notion database from `/settings` → Integrations to fall back to Google Calendar.

### Server Names & Threads

- Pact resolves Discord **server display names / nicknames** (with REST fallback when a member is not cached) for session logs, session commands, `/stats`, mentions in AI chat, and accountability partner names. The AI can also search server members by name or ID with `find_server_members`.
- If names show as global usernames or "Unknown", enable **Server Members Intent** in the Discord Developer Portal (and make sure the bot has View Channels/Read Message History where needed).
- **Threads:**
  - The AI chatbot works in threads (it joins the thread when pinged).
  - Daily summaries, personal reminders, and session log channels can be configured to a thread via `/settings` (channel fields) or `/config` (log channel).
  - `/finish` works in threads, and session messages can be routed to DMs; the **focus voice channel** must be a voice channel — Discord threads are text-only, so a voice channel cannot be a thread.

### Feature Flags (Per User)

All optional features are **off by default**. Each user chooses what to enable; the flags follow the user across servers and are not server-wide. Toggle them in `/settings` → Feature Flags (page 2):

| Flag | What it does |
| --- | --- |
| `voiceReminderEnabled` | Ping when a calendar/Notion task starts and you are not in the focus channel |
| `calendarJustificationsEnabled` | Ask you to explain same-day calendar changes with `/justify` |
| `productivityReviewEnabled` | Improved/unchanged/declined weekly report with STOP / START / CONTINUE |
| `selfRegulationEnabled` | Show the self-regulation section/button in weekly reviews and ping you the next day if missing (failed pings retry) |
| `habitTrackingEnabled` | Habit tracker (`/habits`) with toggleable prebuilt habits (heart coherence, environment optimization) |
| `breakReasonsEnabled` | Ask for and record a break reason whenever a break starts |

The flags are stored per Discord user in `user_feature_flags`; old server-wide flag entries in `config.json` are ignored. Prebuilt habits are toggled per server from `/settings` when `habitTrackingEnabled` is on. Focus interface is a per-user `/settings` route (DM or channel) whose fallback default is set by admins in `/config`. Reality calendar activation is the linked calendar ID in `/settings` → Reality Calendar.

### Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Discord bot token |
| `DISCORD_CLIENT_ID` | Yes (deploy) | Discord application/client ID |
| `DATABASE_PATH` | No | SQLite file path (default `./database.sqlite`) |
| `OPENROUTER_API_KEY` | No (required for AI chat) | OpenRouter API key |
| `NOTION_API_TOKEN` | No | Notion integration token (read-only calendar) |
| `GOOGLE_CREDENTIALS_PATH` / `GOOGLE_TOKEN_PATH` | No | Override Google OAuth file locations |
| `DISCORD_GUILD_ID` | No | Deploy commands to one guild for instant updates |

### config.json Structure

```json
{
  "reminderDelayMinutes": 3,
  "adminUserId": "YOUR_DISCORD_USER_ID",
  "sessionPolicy": { "minMinutes": 10, "maxMinutes": 300 },
  "ai": {
    "enabled": true,
    "model": "nvidia/nemotron-3.5-super-vl:free",
    "decisionModel": "perplexity/pplx-decider-v1.3:free",
    "fallbackModel": "google/gemma-4-31b-it:free",
    "decisionFallbackModel": "langchain/raven-1:free",
    "historyLimit": 10,
    "followUpMessages": 10,
    "reasoning": "medium"
  },
  "guilds": {
    "GUILD_ID": {
      "voiceChannelId": "VOICE_CHANNEL_ID",
      "logChannelId": "LOG_CHANNEL_ID",
      "googleCalendar": {
        "default": { "calendarId": "calendar@group.calendar.google.com", "userId": "DISCORD_USER_ID" }
      },
      "notionCalendar": {
        "default": { "databaseId": "32-hex-notion-db-id", "userId": "DISCORD_USER_ID" }
      }
    }
  }
}
```

## Database Schema

SQLite tables include: `sessions`, `breaks` (now with `reason`/`reason_pending`), `pending_env_photos`, `pending_env_examples`, `reminders`, `user_stats`, `user_settings` (summary time/channel, timezone, `last_productivity_review_date`, `productivity_review_day`, productivity threshold mode/percent/stdev multiplier), `calendar_changes`, `fleeting_notes`, `accountability_settings`, `accountability_links`, `accountability_alerts`, `habit_system_settings`, `habit_definitions` (now with `kind` and `config` for prebuilt habits), `habit_completions`, `weekly_self_regulation`, `self_regulation_prompts`, `notification_routes`, `reality_calendars`, and `user_feature_flags`. Existing databases are migrated automatically at startup.

Legacy token/gacha/submission tables are no longer created by new installs; existing databases may still contain them. Their schema is archived in [`archive/db/legacy_habit_tables.sql`](archive/db/legacy_habit_tables.sql).

## Project Structure

```text
src/
├── commands/
│   ├── config.ts, finish.ts, focus.ts, habits.ts, help.ts, justify.ts,
│   ├── link.ts, notes.ts, settings.ts, stats.ts, status.ts,
│   ├── upload.ts, shutdown.ts
├── events/                # interactionCreate, messageCreate, ready, voiceStateUpdate
├── database/              # db.ts, queries.ts, helpers.ts
├── services/
│   ├── accountabilityService.ts, aiService.ts, aiTools.ts, breakService.ts,
│   ├── calendarService.ts, chartService.ts, customHabitService.ts,
│   ├── decisionService.ts, googleAuth.ts, habitDecisionService.ts,
│   ├── noteService.ts, notificationService.ts, notionService.ts,
│   ├── prebuiltHabitService.ts, productivityReviewService.ts,
│   ├── realityCalendarService.ts, selfRegulationService.ts, sessionService.ts,
│   ├── statsService.ts, summaryService.ts, taskService.ts, breakReasonService.ts
├── types/                 # index.ts, calendar.ts
├── utils/                 # config, discordComponents, errorLogger, featureFlags,
│                          # lateDetection, lifecycle, setupCalendar, taskUtils,
│                          # timeParsing, timeUtils, timezone, userNames
├── deploy-commands.ts
└── index.ts
assets/heart-coherence.mp3 # Heart coherence audio (rename/replace to change it)
archive/                   # Preserved legacy commands (session stop/break/modify, session-policy, etc.)
```

## Development

- `npm run build` — Compile TypeScript
- `npm run dev` — Run with ts-node
- `npm start` — Run compiled bot
- `npm run deploy` — Deploy slash commands
- `npm run setup:calendar` — Google OAuth helper
- `npm run typecheck` — Typecheck
- `npm test` — Typecheck + unit self-check (`tests/selfcheck.ts`, 10 checks)
- `npm run test:unit` — Pure-logic self-check only (routing, habit times, streak rules, windows)
- Voice playback requires `ffmpeg-static` (binary downloaded at install) and `opusscript`

Unhandled errors are written to `logs/errors.json`; if `adminUserId` is set, the admin also gets rate-limited DMs.

## License

ISC

## Contributing

Personal project for habit tracking. Feel free to fork and adapt.
