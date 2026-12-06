# Claude Dashboard

A VS Code extension (TypeScript, no runtime dependencies) for the user's own use. It has three tabs:
- **Usage:** plan-limit meters, usage credits, and tokens per day.
- **Limits:** sessions a limit stopped, with a countdown to the reset, and the limit history.
- **Settings:** the switch for Claude Code's `autoContinueAtUsageLimit`, and the reminder.

The README describes it for the user. Keep it current, and redraw its three screenshots with `tools/screenshot.ps1`
when the view changes.

Layout:
- `src/scanner.ts` reads `~/.claude/projects/*/*.jsonl` and `*/<session>/subagents/*.jsonl`: limit records, titles,
  how each limit was followed, and tokens per 10-minute bucket.
- `src/claudeUsage.ts` reads the plan-limit figures Claude Code saves in `~/.claude.json`.
- `src/usageMath.ts` holds the Usage tab's sums and estimates, and `spendByKind` for "Where tokens went".
- **Where tokens went:** the scanner sorts every request into kinds (`kindOfTool`, `kindsOfReply` in `scanner.ts`).
  Output tokens go to what the reply did: a tool's kind, or `reply`. Input, cache writes and cache reads go to what
  fed the request (`feed`): `prompt` after a user message, or the kind of the previous reply's tool. A request whose
  cache writes exceed both its cache reads and 20K tokens is a `reload`. Subagent files count entirely as `agent`.
  Kinds are kept in 15-minute blocks, so every timezone's midnight falls on a block edge and the day totals match
  the daily chart exactly (checked on 2026-12-07). It doesn't import vscode, so `tools/usage-test.js` can
  run it on the real files.
- `src/claudeSettings.ts` reads and writes the one setting in `~/.claude/settings.json`.
- `src/extension.ts` holds the webview view, status bar item and reminders.
- `media/` holds the webview's script, styles and the activity bar icon.
- `tools/` holds `scan-test.js`, `preview.html` with sample data, and `screenshot.ps1`.

Build: `npm run compile`. Package: `npm run package`. Install: `code --install-extension claude-dashboard-<version>.vsix`.

Facts it relies on, checked on 2026-12-07 against Claude Code 2.1.337:
- **Limit records.** A limit stop is an assistant record with `error: "rate_limit"`, `isApiErrorMessage: true`,
  `quotaLimits.resetsAt` (Unix seconds) and `quotaLimits.rateLimitType`. The types seen are `five_hour`,
  `seven_day` and `seven_day_overage_included`.
- **Who continued.** On a user record, `origin.kind` is `human` when the user typed the prompt. The kind used when
  Claude Code continues by itself hasn't been seen yet, so anything other than `human` counts as automatic.
- **Opening a session.** `claude-vscode.editor.open(sessionId, prompt)` opens a session with the prompt typed in. It
  never sends the prompt, and if the session is already open it only brings that panel forward. The
  `vscode://anthropic.claude-code/open?session=&prompt=` link does the same.
- **Usage figures.** `~/.claude.json` holds `cachedUsageUtilization`: `fetchedAtMs`, and `utilization` with
  `five_hour` and `seven_day` (`utilization_precise`, `resets_at` as ISO). It also holds `extra_usage`, `spend`
  (`amount_minor`/`exponent`) and `seven_day_breakdown.rows`. This is the `/api/oauth/usage` response, and Claude
  Code refreshes it about every 30 minutes while it runs. Calling that endpoint ourselves with the user's OAuth
  token was refused by the permission check, and it isn't needed.
- **Tokens.** An assistant record's `message.usage` holds the counts, and `message.id` identifies the reply. A
  streamed reply repeats the same id and usage over several records, so a reply counts once.
- **No token totals for limits.** Anthropic gives limits only as percentages. Converting tokens into a percentage with a fixed table was tried on 2026-12-07 against real usage and didn't match the reported percentage. So the dashboard estimates only from the window's own pace, and labels every estimate as one.
  - Reply cost is `costOf` in `scanner.ts`: input + 5 × output + 2 × cache writes (1-hour cache) + 0.1 × cache
    reads, Anthropic's relative prices.
  - The window's cost when the percentage was saved, divided by that percentage, gives the cost of 1%.
  - Time left comes from the cost per hour over the last hour (5-hour limit) or the last day (weekly).
  - Replies left come from the average cost of the latest conversation's last 5 main-thread replies.
- **Refreshing the figures.** `claude -p /usage --no-session-persistence` (Claude Code's own program, from the Claude
  Code extension's `resources/native-binary`) is a local command (`supportsNonInteractive`). It fetches the usage
  figures, updates `cachedUsageUtilization` in `~/.claude.json`, prints them, and exits in about 3.5 s, without a
  model request. Tested on 2026-12-07. Run it without a shell: Git Bash rewrites `/usage` into a path, and Claude then
  gets it as a prompt. Claude Code makes a `~/.claude/projects/<folder>/memory` folder for each new folder it starts
  in, so `src/usageRefresh.ts` runs it from the home folder.
- **/usage output** (2.1.337): stdout has "What's contributing to your usage?" with periods headed
  `Last 24h · <n> requests · <n> sessions` and lines `  <n>%  Start fresh when you switch tasks · run /clear`, plus notes
  such as `Top skills: /<skill> <n>%`. stderr has `Warning: this sign-in ends between <date> and <date> (...)`.
  `src/usageReport.ts` parses both and saves them to the extension's global storage (`usage-report.json`), which
  every window watches. The refresher also runs when that report is over an hour old.
- **Cache lifetime.** A reply's `usage.cache_creation` splits cache writes into `ephemeral_1h_input_tokens` and
  `ephemeral_5m_input_tokens`. Claude Code's sessions here write the 1-hour cache. A conversation's cache expires
  that long after its last request (`cacheStates` in `usageMath.ts`), and its context is the last request's input +
  cache writes + cache reads.
- **The setting.** `autoContinueAtUsageLimit` is a documented Claude Code setting, offered in the terminal's
  `/config` but not in the VS Code panel's. It's untested whether a session in the VS Code panel continues by itself
  when it's on. The history shows this the first time it happens.

Rules:
- **The session files are the user's real data.** Read them, never write them. The same goes for `~/.claude.json`,
  which the dashboard only reads.
- **Never read or use the user's Claude login** (`~/.claude/.credentials.json`).
- **The settings file is also real.** Test changes to `~/.claude/settings.json` on a copy, through
  `CLAUDE_CONFIG_DIR`.
- **Don't send a message to a real session to test.** A test that continues a session uses the user's quota and
  changes their work.
- Commit and push only when asked.
