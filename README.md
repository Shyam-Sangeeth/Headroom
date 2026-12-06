# Claude Dashboard

A VS Code extension for your Claude Code use. It shows how much of your plan's 5-hour and weekly limits is left
and how many tokens you've used. It also tracks sessions that a usage limit stopped, counts down to each reset,
and can turn on Claude Code's own "continue automatically" setting.

Open it from the clock icon in the activity bar, or with **Claude Dashboard: Show**. It has four tabs.

| Usage | Tips | Limits | Settings |
|---|---|---|---|
| ![Usage tab](docs/screenshots/usage.png) | ![Tips tab](docs/screenshots/tips.png) | ![Limits tab](docs/screenshots/limits.png) | ![Settings tab](docs/screenshots/settings.png) |

## Usage

- **Plan limits.** One bar each for the 5-hour limit and the weekly limit, plus any per-model weekly limits your
  plan has. Each bar shows:
  - how much is left and how much is used
  - when the limit resets, with a countdown
  - the tokens used in the current window

  At 75% a bar turns amber and says "Getting close to the limit". At 90% it turns red and says "Almost at the
  limit". The percentages are whole numbers, as in `/usage`. Anthropic rounds them up, so 9.1% shows as 10%, and
  hovering the figure shows the exact one. When more than one product has use this week, a line below the bars shows
  how the week's use splits between them, for example "Claude Code 92%, Chats 8%".
- **Tokens left.** Anthropic gives limits only as a percentage, never as a number of tokens. So "about 1.2M left at this
  rate" is an estimate. It takes the tokens you used in this window per percent of the limit, and applies
  that to the percent left. It appears once at least 3% of the limit is used. Fewer tokens fit if you switch to a
  costlier model, Opus rather than Haiku for instance, or write longer replies.
- **How long it lasts.** Under each bar, two estimates:
  - **Time.** Whether the limit lasts until its reset at your current pace, or about when it runs out, for example
    "you'll reach this limit in about 1h 25m (around 3:05), before it resets". The pace is your use over the last hour for the
    5-hour limit, and over the last day for the weekly limit.
  - **Replies.** About how many more replies fit in your current conversation, for example "That leaves room for
    about 65 more replies". This depends on the conversation's size, because every reply re-reads its whole context. Starting a
    new conversation fits more replies.

  A chart above this text shows the same. A solid line shows the limit used so far in this window, and a dashed line
  shows where your current pace takes it: up to 100%, marked "Limit reached at about 3:05", or on to the reset. Hover the chart
  for the % used at any time.

  Both estimates weigh each reply by Anthropic's relative prices: output at 5×, cache writes at 2× and cache reads at 0.1× an
  input token. The cost of your use so far in the window, against the percentage used, gives the cost of 1% of the
  limit. Hover the line for how it was worked out. Switching model changes both estimates.
- **Usage credits.** Whether credits are on, and what you spent this month. Credits pay for use past your plan
  limits. When credits are on and have a monthly cap, a bar shows how much of the cap is used.
- **Tokens used, last 7 days.** Today's total on the left and the week's total on the right, above a column per day
  with its total on top. Hover a day for its input, output, cache writes and cache reads, or choose **Show as
  table**.

  "Used" counts input, output and cache writes. Cache reads are listed apart. They are most of the count, because a
  long session reads its whole context from the cache on every reply, but they cost far less. Subagents' tokens are
  included.
- **Where tokens went.** What the tokens were spent on, largest first, for the last 7 days or any one day. Pick
  the period from the list, or click a day in the chart above (click it again for all 7 days). The kinds of work:

  | Kind | What it covers |
  |---|---|
  | Reloading conversations | Writing a conversation's whole context to the cache again: after a break of over an hour, after a compaction, or when a session starts or resumes |
  | Shell commands | Running commands, and the output they send back |
  | Reading and searching files | Read, Grep and Glob, and the contents they send back |
  | Editing files | Edit and Write |
  | Subagents | Starting subagents, their own work, and their reports |
  | Claude's replies | What Claude writes to you, including its thinking |
  | Your messages | What you type, with the reminders Claude Code adds to it |
  | Web pages and searches | WebFetch and WebSearch |
  | MCP tools | Tools from MCP servers. Hover for each server |
  | Skills | Loading and following skills. Hover for each skill |
  | Other tools | Other built-in tools. Hover for each tool |

  Each kind keeps its own colour whatever the period or session: reloads blue, shell commands orange, reading files
  teal, editing files amber, subagents pink, Claude's replies green and your messages violet. Web, MCP tools, skills
  and other tools share grey. The colours come from a palette checked for colour-blind readers, and every bar carries
  its name too. The bars in **By session** are grey, because they show sessions rather than kinds of work.

  **By session.** Below the bars, every session used in the period, largest first, with its share of the period's
  tokens. Only sessions used in the last 7 days are listed, and subagents count toward the session that started them.
  The section says so ("Sessions used in the last 7 days"). Click a session, or pick it from the list under the period, to narrow the bars above to that session. Click it
  again, or pick **All sessions**, to go back. Hover a session for its project, when it was last used, and its three
  biggest kinds of work.

  Each request's output counts toward what Claude did: a reply, or the tool it called. Its input and cache writes
  count toward what it received: your message, or the result of the tool called before it. A request that writes more
  to the cache than it reads (over 20K tokens) counts as a reload. On this PC, reloads were about half of all tokens
  in the first week of December, so taking breaks of over an hour in a long conversation costs a lot.

- **Conversation caches.** Each conversation used in the last day, with a countdown to when its cache expires and the
  size of its context. Anthropic keeps a conversation's context cached for an hour after its last request. A message
  after that writes the whole context again (a reload), which is often the biggest share of your tokens. Under 10
  minutes left, the countdown turns amber and a **Cache 8m** item appears in the status bar. An expired cache says how
  many tokens your next message there would reload, and that `/clear` costs far less. Times can be up to a minute late,
  because they count from when each reply was saved.
- **Sign-in warning.** When `/usage` warns that your Claude Code sign-in ends soon, a banner above the tabs
  says so and how to sign in again. It goes away after the next run that doesn't warn.

### Where the figures come from

Each section's heading shows when its figures last changed, for example "Updated at 1:45". For Plan limits and
Usage credits that is when Claude Code last checked your usage with Anthropic. For the token sections and the Limits
tab it is your latest Claude Code reply on this PC.

The limit percentages are the ones `/usage` shows. Claude Code saves them in `~/.claude.json`
(`cachedUsageUtilization`) each time it checks your usage, about every half hour while it runs. The dashboard reads
that file, so the figures are as fresh as Claude Code's last check, and the tab shows when that was. After a limit
resets, its bar shows 0% used until Claude Code checks again.

The token counts come from your session files. Claude Code saves each reply's token usage there.

## Tips

The tips `/usage` gives under "What's contributing to your usage?", for the last 24 hours
and the last 7 days. For example "76% Start fresh when you switch tasks · run /clear": the share of your usage the
tip applies to, as Claude Code works it out from the sessions on this PC. The dashboard saves them from its
background `/usage` run (see Settings), which runs at least once an hour for them.

## Limits

- **Waiting for reset**: every session whose last message is a usage-limit stop, with a countdown to the reset.
  Each card has three buttons:
  - **Continue** opens the session in Claude Code with your continue message typed in. Press Enter to send it.
  - **Open** opens the session without typing anything.
  - **Dismiss** stops showing the session here.

  A session stays in this list for 8 days after its limit, unless it continues or you dismiss it. The tab's name
  shows how many sessions are waiting, for example "Limits (1)".
- **Limit history**: the 5-hour and weekly limits you hit in the last 7 days. Each entry shows when the limit was hit
  and when it reset. It also shows how the session went on:
  - **Continued automatically**: Claude Code continued it by itself.
  - **You continued**: you typed the next message.
  - **Waiting**: the session is still paused.
  - **Not continued**: the session was left as it was.

  If you tried again before the reset and hit the same limit again, those stops are one entry, shown as "×3".
- **Status bar**: while a session is waiting, the status bar shows the time to the next reset, for example
  `Claude 1h 23m`. After the reset it shows `Claude: ready to continue`.

## Settings

- **Continue automatically at usage limit.** This is Claude Code's own setting, `autoContinueAtUsageLimit` in
  `~/.claude/settings.json`. When it's on, Claude Code waits for the limit to reset and continues the task by itself.
  The VS Code panel's `/config` doesn't list this setting, so the dashboard provides the switch. The switch changes
  only that one key in the file. The dashboard won't change the file if it isn't plain JSON.
- **Refresh usage figures** (`claudeDashboard.refreshUsageMinutes`, 15 by default, 0 for off). Claude Code saves the
  plan-limit figures only when it checks your usage, so they go stale while you aren't using it. When they're over 15
  minutes old, the dashboard runs Claude Code's own `/usage` in the background (`claude -p /usage
  --no-session-persistence`, from your home folder, with no window). Claude Code answers `/usage` itself: it fetches
  the figures from Anthropic and saves them, without sending anything to the model. So it uses no tokens and saves
  no session. Only one VS Code window runs it at a time. While it runs, Plan limits says "Updating…".
- **Remind me at reset** (`claudeDashboard.remindAtReset`). If a paused session still hasn't continued
  `claudeDashboard.reminderDelaySeconds` after its reset (2 minutes by default), a notification appears with a
  **Continue** button. When several VS Code windows are open, only one shows the notification. The window that has
  the session's folder open gets it first.
- **Continue message** (`claudeDashboard.continueMessage`). The text that **Continue** types into the session. The
  default is `Continue`.
- `claudeDashboard.historyDays`: how many days of limits the history shows. The default is 7.

### Why Continue doesn't send the message

Claude Code lets other extensions open a session with a prompt typed in, but not send one. If the session is
already open in a panel, Claude Code only brings that panel forward and leaves its input alone. To have a session
go on with nobody at the PC, turn on **Continue automatically at usage limit**.

A session that ran in another folder opens in a new window for that folder, because Claude Code opens sessions per
workspace.

## How it works

Claude Code writes every session to `~/.claude/projects/<project>/<session>.jsonl`, and each subagent's work to
`<session>/subagents/*.jsonl` beside it. With `CLAUDE_CONFIG_DIR` set, these live under that folder instead.

- **Limits.** When a limit stops a session, the file gets a record with `"error": "rate_limit"`. That record holds the
  reset time (`quotaLimits.resetsAt`, in Unix seconds) and the kind of limit (`rateLimitType`, for example
  `five_hour` or `seven_day`).
- **How a session went on.** The next prompt in the file shows this. Its `origin.kind` is `human` when you typed it,
  and something else when Claude Code started it.
- **Tokens.** Each reply's assistant record carries its token usage. A streamed reply is written as several records
  with the same message ID, so each reply is counted once.

What the extension touches:
- It reads these files, `~/.claude.json` and `~/.claude/settings.json`.
- It writes only the one setting above.
- It doesn't use your Claude login itself, and sends nothing anywhere. To refresh the plan-limit figures it runs
  Claude Code's own `/usage` (see Settings), and Claude Code does the asking.

How it reads the session files:
- The first time, it reads all the files in the background. That took about 3 seconds for 1.4 GB of session data.
- It remembers what it read in each file, so later it reads only the lines a session adds. It follows the files as
  Claude Code writes them, and checks every file once a minute in case it missed a change.
- **Rescan** in the footer, or **Claude Dashboard: Rescan Sessions**, reads everything again.

## Building

Requires Node.js.

```
npm install
npm run compile
npm run package          # writes claude-dashboard-<version>.vsix
code --install-extension claude-dashboard-<version>.vsix
```

To try it without installing, open this folder in VS Code and press F5.

Helper scripts in `tools/`:

- `scan-test.js` runs the scanner over your session files outside VS Code and prints every limit it finds. Run it
  with `node tools/scan-test.js` after `npm run compile`.
- `screenshot.ps1` redraws the three screenshots in `docs/screenshots/` from the sample data in
  `tools/preview.html`.
