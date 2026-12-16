# Headroom for Claude Code

[![Tests](https://github.com/Shyam-Sangeeth/Headroom/actions/workflows/test.yml/badge.svg)](https://github.com/Shyam-Sangeeth/Headroom/actions/workflows/test.yml)

<img src="media/icon.png" width="64" align="right" alt="">

A VS Code extension for your Claude Code use. It shows how much of your plan's 5-hour and weekly limits is left, how
long it lasts at your pace, where your tokens go, and what they'd cost on the API. It shows when each conversation's
cache expires and how full its context window is. It also tracks sessions that a usage limit stopped, counts down to
each reset, and can have Claude continue the task by itself once the limit resets, in the VS Code panel as well as
the terminal. If you have several Claude accounts, it shows them side by side, switches the Claude Code panel between
them, and keeps one list of chats for all of them.

Headroom is an independent extension. It isn't made or supported by Anthropic.

<img src="docs/screenshots/overview.png" width="340" alt="The Usage tab: the 5-hour and weekly limits, each with a chart of the window and an estimate of how long it lasts">

Open it from the Headroom icon in the activity bar (a line rising toward a limit), or with **Headroom: Show**. It
has six tabs, and a seventh in beta:

- **[Usage](#usage):** your plan limits with estimates, tokens per day, where they went, what they'd cost on the
  API, and your biggest requests.
- **[Cache](#cache):** when each conversation's cache expires, and how full each context window is.
- **[Tips](#tips):** Claude Code's own tips from `/usage`.
- **[Limits](#limits):** sessions a limit stopped, a countdown to the reset, continuing automatically, and the limit
  history.
- **[Accounts](#accounts):** your Claude accounts side by side, and which one the Claude Code panel uses.
- **[RC](#rc-beta)** (beta, shown once you turn it on in Settings): your chats of the last 30 days, with whether
  Remote Control is on.
- **[Settings](#settings)** (the ⚙ at the end of the tab bar): billing, the usage refresh, your plan's price, each
  model's prices, which Usage sections show, and beta features.

The panel remembers the open tab and the choices you make in it (periods, the session you narrowed to, the table
view, a collapsed history, collapsed sections), also when you switch the sidebar to another view and back.

Two status bar items appear when needed: a countdown while a session waits for its limit to reset, and a cache
countdown when a conversation's cache expires within 10 minutes. Each opens its tab.

<img src="docs/screenshots/statusbar.png" width="480" alt="The status bar: Cache 8m and Claude 1h 23m, with the reset countdown tooltip">

## Requirements

- VS Code 1.95 or later.
- Claude Code, with a Claude plan (Pro, Max, Team or Enterprise) or API billing: an Anthropic API key or Console
  account, or Amazon Bedrock, Google Vertex AI or Microsoft Foundry (see below). Headroom reads what Claude Code
  saves on your computer.
- Windows. Headroom is written to work on macOS and Linux too, and its tests pass on both. On macOS it has been used
  with Claude Code on Amazon Bedrock; on Linux, not yet. Continuing automatically at a usage limit has been tried on
  Windows only.
- Node.js isn't needed. If **Continue automatically at usage limit** says it can't run its hook, install Node.js
  from [nodejs.org](https://nodejs.org) and turn the switch on again.

## Installing

Install Headroom from the
[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=shyam-sangeeth.headroom-for-claude-code):
search for **Headroom for Claude Code** in VS Code's Extensions view and click **Install**, or run
`code --install-extension shyam-sangeeth.headroom-for-claude-code` in a terminal. The Headroom icon appears in the
activity bar. VS Code keeps it up to date like any other extension.

In Cursor, Windsurf, VSCodium and other editors built on VS Code, install it from
[Open VSX](https://open-vsx.org/extension/shyam-sangeeth/headroom-for-claude-code) the same way. Headroom has been
tested in VS Code only, so please open an [issue](https://github.com/Shyam-Sangeeth/Headroom/issues) if something
doesn't work in yours.

If you installed Headroom 0.4.1 or earlier from a `.vsix`, that copy has the old ID `shyam-sangeeth.headroom`. When
you install the new one, Headroom asks to uninstall the old copy and then reload the window. Your settings and
history carry over, except stopped sessions you dismissed on the Limits tab, which show again until their reset. The
old copy's cleanup runs at the next full restart of VS Code and turns **Continue automatically at usage limit** off;
Headroom then turns it back on in the accounts that had it, and tells you.

Each version is also on the [Releases page](https://github.com/Shyam-Sangeeth/Headroom/releases) as a `.vsix` file.
To install one, open the Extensions view, click **⋯** at its top, choose **Install from VSIX…** and pick the file.

To remove Headroom, uninstall it from the Extensions view: see [Keeping it working](#the-auto-continue-hook) for what
its cleanup removes.

## Plans and API billing

Headroom works out from Claude Code's sign-in how your use is paid for, and shows what fits:

- **A Claude plan** (Pro, Max 5x, Max 20x, Team, Enterprise) has usage limits and no charge per token. Everything below
  applies. Each plan's limits come from the percentages Anthropic reports for it, so the estimates fit any plan's
  size. Max plans can also have weekly limits per model (Opus, Sonnet), each with its own bar. **Models and API cost**
  compares your use with your plan's price: Pro $20, Max 5x $100, Max 20x $200. Team and Enterprise have no fixed
  price, so the comparison shows once you set yours in **Settings**.
- **API billing** (an Anthropic Console account or an API key) charges per token and has no usage limits. The plan
  limits, usage credits and the Limits tab are hidden, and so are the alerts, reminders, the "continued"
  notification and the status bar countdown. The cost section is called **Cost** and shows about what Anthropic bills, at its list prices (your invoice can
  differ with discounts, the Batch API, fast mode or a cloud provider's prices). **Biggest requests** shows each
  request's cost too. The background `/usage` run only fetches the Tips tab's tips, once an hour.
- **Claude Code through Amazon Bedrock, Google Vertex AI or Microsoft Foundry** (`CLAUDE_CODE_USE_BEDROCK=1` and the
  like, in Claude Code's `settings.json`, the Claude Code extension's environment variables or VS Code's environment)
  counts as API billing. There's no Claude sign-in, so the Accounts tab names the provider instead of asking you to
  sign in, and no `/usage`, so Headroom doesn't run it and the Tips tab has no tips. **Cost** uses Anthropic's list
  prices; your cloud provider's can differ, and you can set them in Settings' [API prices](#api-prices). Model names as these providers write them (`us.anthropic.claude-sonnet-5-5`)
  count as the models they are.

<img src="docs/screenshots/cost-api.png" width="340" alt="The Cost section with API billing">

Settings shows what Headroom found under [Plan and billing](#plan-and-billing). If it's wrong, for example when you're
signed in to a plan but Claude Code uses an API key, click **Change** beside **Billing**.

## Usage

The Usage tab's sections can be shown or hidden, put in another order, and collapsed. A new install shows all of
them; choose which in [Settings](#usage-sections).

- **▾** before a section's title, or a click on the heading, collapses the section to one line, such as
  "5-hour 63% · Weekly 81%" or "1.9M today · 11M in 7 days". Click again to open it. Collapsed sections stay
  collapsed when you switch views or restart VS Code.
- **⋯** at the end of the heading has **Move up**, **Move down** and **Hide**, and **All sections…**, which opens
  Settings. A move passes over sections the tab doesn't draw, such as Plan limits with API billing. A click elsewhere
  or Esc closes it.

<img src="docs/screenshots/usage-collapsed.png" width="340" alt="The Usage tab with its sections collapsed to one line each, and a section's menu open">

### Plan limits and estimates

Pictured at the top of this page.

- **The bars.** One bar each for the 5-hour limit and the weekly limit, plus any per-model weekly limits your
  plan has. Each bar shows:
  - how much is left and how much is used
  - when the limit resets, with a countdown
  - the tokens used in the current window

  At 75% a bar turns amber and says "Getting close to the limit". At 90% it turns red and says "Almost at the
  limit". When a limit stops a session, the bar shows 100% at once and says "Limit reached at 2:33", without waiting
  for Claude Code's next check of the figures. The limit message in the session file says so first. The chart's line
  then steps up to 100% at that time. This lasts until the reset, until the limit is [reset early](#early-resets), or
  until the session goes on before it, for example on usage credits. The percentages are whole numbers, as in
  `/usage`. Anthropic rounds them up, so 9.1% shows as 10%, and hovering the figure shows the exact one. When more
  than one product has use this week, a line below the bars shows how the week's use splits between them, for
  example "Claude Code 92%, Chats 8%".
- **Tokens left.** Anthropic gives limits only as a percentage, never as a number of tokens. So "about 1.2M left at this
  rate" is an estimate. It takes the tokens you used in this window per percent of the limit, and applies
  that to the percent left. It appears once at least 3% of the limit is used. Fewer tokens fit if you switch to a
  costlier model, Opus rather than Haiku for instance, or write longer replies.
- **How long it lasts.** Under each bar, two estimates:
  - **Time.** Whether the limit lasts until its reset at your current pace, or about when it runs out, for example
    "you'll reach this limit in about 1h 25m (around 3:05), before it resets". The pace is your use over the last
    hour for the 5-hour limit, and over the last day for the weekly limit (or your usual week: see **Weekly
    forecast**).
  - **Replies.** About how many more replies fit in your current conversation, for example "That leaves room for
    about 65 more replies". This depends on the conversation's size, because every reply re-reads its whole
    context. Starting a new conversation fits more replies.

  A chart above this text shows the same. A solid line shows the limit used so far in this window, and a dashed
  line (**Projected at your current pace**) shows where your current pace takes it: up to 100%, marked "Limit
  reached at about 3:05", or on to the reset. Hover the chart for the % used at any time.

  Both estimates weigh each reply by what it would cost on the Claude API, at its own model's price (see
  **Models and API cost**, and [API prices](#api-prices) in Settings). On Opus 5.5, for example, output costs 5× an input token, a write to the 1-hour cache 2×
  and a cache read 0.05×. The cost of your use so far in the window, against the percentage used, gives the cost of
  1% of the limit. Hover the estimate's text for how it was worked out. Switching model changes both estimates.
- **Weekly forecast.** One day's pace swings a lot: a busy evening projects running out, and a quiet night projects
  plenty left. So once your session files go back at least 2 weeks, the weekly limit uses your usual week instead. It
  adds what you used in the same days and hours of your last 2 to 4 weeks to what you've used so far, for example
  "At your usual pace, this limit reaches about 94% by the reset (88 to 100%)". The typical week is the median of
  those weeks, so one unusually heavy or quiet week doesn't sway it. When your busiest past week would run it out, a
  second sentence says when. On the chart, the dashed **Typical week** line runs through a shaded band from your
  quietest past week to your busiest (**Quietest to busiest**). Small bars below show a typical Monday to Sunday:
  each weekday's median over the same weeks, so the bars for the days left add up to about what the sentence says.
  The weekly limit's run-out alert then uses the typical week too ("At your usual pace, …"), so it fires less often
  on a single busy evening. Claude Code deletes session files after 30 days by default, so 4 weeks is as far back as
  it can look.

### Usage credits

Whether credits are on, and what you spent this month. Credits pay for use past your plan
limits. When credits are on and have a monthly cap, a bar shows how much of the cap is used.

### Tokens used, last 7 days

<img src="docs/screenshots/tokens.png" width="340" alt="Tokens used, last 7 days">

Today's total on the left and the week's total on the right, above a column per day
with its total on top. Hover a day for its input, output, cache writes and cache reads, or choose **Show as
table**.

"Used" counts input, output and cache writes. Cache reads are listed apart. They are most of the count, because a
long session reads its whole context from the cache on every reply, but they cost far less. Subagents' tokens are
included.

### Where tokens went

<img src="docs/screenshots/where-tokens-went.png" width="340" alt="Where tokens went">

What the tokens were spent on, largest first, for the last 7 days or any one day. Pick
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
| MCP tools | Tools from MCP servers. Open it for each server |
| Skills | Loading and following skills. Open it for each skill |
| Other tools | Other built-in tools. Open it for each tool |

Each kind keeps its own colour whatever the period or session: reloads blue, shell commands orange, reading files
teal, editing files amber, subagents pink, Claude's replies green and your messages violet. Web, MCP tools, skills
and other tools share grey. The colours come from a palette checked for colour-blind readers, and every bar carries
its name too. The bars in **By session** are grey, because they show sessions rather than kinds of work.

**Each MCP server, skill and tool.** Click **MCP tools**, **Skills** or **Other tools** (▸) to open it: it lists
every server, skill or tool in it, largest first, with its tokens and what they would cost at API prices (each
request's own model at your [prices](#settings), as in **Models and API cost**). Like the tokens, the cost leaves out
cache reads: those are the whole conversation read again, and would make a small tool result look as costly as the
conversation. That shows which ones are worth turning off. claude.ai's connectors show by name, such as "claude.ai
Google Drive". A subagent's own tool calls count under **Subagents**, not here. The list follows the period and the
session you picked, and stays open when you switch views. It can't count what an MCP server's tool definitions add to every
request whether you use it or not: the session files don't show that apart.

**By session.** Below the bars, every session used in the period, largest first, with its share of the period's
tokens. Only sessions used in the last 7 days are listed, and subagents count toward the session that started them.
The section says so ("Sessions used in the last 7 days"). Click a session, or pick it from the list under the
period, to narrow the bars above to that session. Click it again, or pick **All sessions**, to go back. Hover a
session for its project, when it was last used, and its three biggest kinds of work.

Each request's output counts toward what Claude did: a reply, or the tool it called. Its input and cache writes
count toward what it received: your message, or the result of the tool called before it. A request that writes more
to the cache than it reads (over 20K tokens) counts as a reload. In one week of heavy use, reloads were about half of
all tokens, so taking breaks of over an hour in a long conversation costs a lot.

### Models and API cost

<img src="docs/screenshots/models.png" width="340" alt="Models and API cost">

Which models did the work, and what the same requests would cost on the Claude API at
Anthropic's list prices, for today, the last 7 days or the last 30 days. A bar splits the cost into cache reads,
cache writes, output and input; cache reads are usually the biggest part, because every reply re-reads the whole
conversation. Each model has a row with its requests and cost, and says when subagents made most of them. Your plan
doesn't charge per token, so this is the value of your use, not a bill. To give it a scale, a line compares it with
your plan's price, for example "About $120 a month at this rate: 6.0× what your Pro plan costs ($20)". The plan
price is its US monthly price (Pro $20, Max 5x $100, Max 20x $200), with several accounts all their plans added up,
unless you set your own ([Plan price](#plan-and-billing) in Settings). The
prices are Anthropic's list prices of 3 November 2026, and the section says so; a model Headroom has no price for
shows "price unknown" and isn't in the total. To use other prices, for example your cloud provider's, change them
in [API prices](#api-prices) in Settings; the section then says it uses your prices.

### Biggest requests

<img src="docs/screenshots/biggest.png" width="340" alt="Biggest requests">

The 8 largest single requests of the last 7 days, each with its share of the week's tokens
(input, output and cache writes, as **Where tokens went** counts them). Each row says when it was, what kind of
request it was and what made it big, for example "Mon 05:32 · reload after 3h · 652K written". When most of them are
reloads, a line above the list says so: those are the ones a habit can avoid, by sending the next message before the
cache expires (see the **Cache** tab) or by starting fresh with `/clear`. Hover a row for its full token counts, or
click it to open the session in Claude Code.

### Sign-in warning

When `/usage` warns that your Claude Code sign-in ends soon, a banner above the tabs
says so and how to sign in again. It goes away after the next run that doesn't warn. Once you've signed in again,
Headroom checks within a minute or two (signing in changes `~/.claude.json`, and while the banner shows, a change
there makes it run `/usage` again, at most every 5 minutes). **Check again** in the banner checks at once.

<img src="docs/screenshots/signin-banner.png" width="340" alt="The sign-in banner">

### Where the figures come from

Each section's heading shows when its figures last changed, for example "Updated at 1:45". For Plan limits and
Usage credits that is when Claude Code last checked your usage with Anthropic. For the token sections and the Limits
tab it is your latest Claude Code reply on this PC.

Plan limits, Usage credits and the Tips tab also show a small timer beside it, for example **↻ 4:08**: the time until
Headroom's next background `/usage` run updates them (see [Usage figures](#usage-figures) in Settings). It reads
**↻ soon** once the run is due, since the check runs once a minute, and **↻ updating…** while the run is going. Claude
Code also updates the figures itself while it's running, so they can change before the timer runs out. The token
sections have no timer: they update within a second of each reply.

The limit percentages are the ones `/usage` shows. Claude Code saves them in `~/.claude.json`
(`cachedUsageUtilization`) each time it checks your usage, about every half hour while it runs. The dashboard reads
that file, so the figures are as fresh as Claude Code's last check, and the tab shows when that was. After a limit
resets, its bar shows 0% used until Claude Code checks again.

The token counts come from your session files. Claude Code saves each reply's token usage there.

## Cache

<img src="docs/screenshots/cache.png" width="340" alt="Cache tab: conversation caches and context windows">

Each conversation used in the last day, with a countdown to when its cache expires and the size of its context.
Anthropic keeps a conversation's context cached for an hour after its last request. A message after that writes the
whole context again (a reload), which is often the biggest share of your tokens. Under 10 minutes left, the countdown
turns amber and a **Cache 8m** item appears in the status bar; clicking it opens this tab. An expired cache says how
many tokens your next message there would reload, and that `/clear` costs far less. Times can be up to a minute late,
because they count from when each reply was saved.

Below the caches, **Context windows** lists each conversation used in the last 7 days, newest first, with how full
its context window is: what its latest request sent, out of the window Claude Code measures it against, for example
"481K of 1M tokens · 48%", the same as `/context` shows. That's the model's own window, or a smaller auto-compact
window when you set one: the `CLAUDE_CODE_AUTO_COMPACT_WINDOW` environment variable (in Claude Code's `settings.json`,
the Claude Code extension's environment variables, or VS Code's environment) or the `autoCompactWindow` setting. The
bar turns amber at 50% and red at 80%. A conversation's context is everything Claude reads again on
each reply, so a fuller one costs more per reply, and near the limit Claude Code compacts it. `/compact` summarizes
it now; `/clear` starts fresh. After a compaction the row shows the compacted size at once, without waiting for the
next reply. Each row also shows the model and when the conversation was last used.

## Tips

<img src="docs/screenshots/tips.png" width="340" alt="Tips tab">

The tips `/usage` gives under "What's contributing to your usage?", for the last 24 hours
and the last 7 days. For example "76% Start fresh when you switch tasks · run /clear": the share of your usage the
tip applies to, as Claude Code works it out from the sessions on this PC. The dashboard saves them from its
background `/usage` run (see Settings), which runs at least once an hour for them.

## Limits

<img src="docs/screenshots/limits.png" width="340" alt="Limits tab: a session waiting for its reset, and the limit history">

- **Waiting for reset**: every session whose last message is a usage-limit stop, with a countdown to the reset
  (or "Reset early at …" once the limit has been [reset early](#early-resets)). Each card has three buttons:
  - **Continue** opens the session in Claude Code with your continue message typed in. Press Enter to send it.
  - **Open** opens the session without typing anything.
  - **Dismiss** stops showing the session here.

  A session stays in this list for 8 days after its limit, unless it continues or you dismiss it. The tab's name
  shows how many sessions are waiting, for example "Limits (1)".
- **Limit history**: the 5-hour and weekly limits you hit in the last 7 days. Each entry shows when the limit was hit
  and when it reset ("Reset early at …" for an early reset). It also shows how the session went on:
  - **Continued automatically**: Claude Code continued it by itself.
  - **You continued**: you typed the next message.
  - **Waiting**: the session is still paused.
  - **Not continued**: the session was left as it was.

  If you tried again before the reset and hit the same limit again, those stops are one entry, shown as "×3". A stop
  after an early reset is an entry of its own, even though Claude Code gives it the same reset time.
- **Status bar**: while a session is waiting, the status bar shows the time to the next reset, for example
  `Claude 1h 23m`. After the reset (or an early one) it shows `Claude: ready to continue`. Clicking it opens this
  tab.

### Early resets

<img src="docs/screenshots/limits-early.png" width="340" alt="Limits tab: a weekly limit reset early, days before it was due">

A limit can be reset before its time: Anthropic offers a free reset once, and sometimes resets everyone's limits
early. Nothing in the session file or in Claude Code's figures says a reset happened: the limit keeps its reset time,
and only its percentage drops. So when figures fetched after a stop show that limit under 90% before its reset time,
Headroom treats it as reset from the first time it sees that, even if your use climbs back up before the original
reset. Under 90%, so a figure like 99.6% isn't taken for a reset; a real one drops to about 0%. This is for the
5-hour and weekly limits, not a per-model weekly limit, and each stop is judged on the figures of the account that hit
it. Then:

- the bar in **Plan limits** shows the real figure instead of 100%;
- the card says, for example, "Reset early at 19:30 (it was due on 12 Dec at 23:30)", and the countdown goes;
- the status bar shows `Claude: ready to continue` (or, while another session still counts down, its tooltip says a
  session can continue now);
- the limit history marks the stop "Reset early", also after the session has gone on;
- the reset reminder comes now ("Your Claude weekly limit has been reset early, but … hasn't continued yet");
- the auto-continue hook continues the session (see [below](#the-auto-continue-hook)), and a notice says so;
- the estimates and the chart count your use from the stop that was reset early, not from the start of the week
  (nothing can be used between the stop and the reset), and the limit alerts start afresh.

A session that went on before Headroom saw new figures, for example on usage credits, isn't counted as reset early
by figures fetched after it went on.

<img src="docs/screenshots/notification-early.png" width="480" alt="Two notifications: a weekly limit reset early with a session still to continue, and one that continued by itself">

While a limit has stopped a session on the account the Claude Code panel uses (and you haven't dismissed it),
Headroom fetches its figures every 5 minutes (the [Refresh usage figures](#usage-figures) interval) even when you
aren't using Claude Code, so an early reset shows within about that long. Another account's figures are fetched only
when you click **Check now** on its card.

### Limit settings

On the Limits tab, between the waiting sessions and the limit history.

<img src="docs/screenshots/limit-settings.png" width="340" alt="Limit settings">

- **Continue automatically at usage limit.** When a usage limit stops a session, Claude continues the task once the
  limit resets. Turning it on asks first, then changes Claude Code's settings file, `~/.claude/settings.json`:
  - It sets `autoContinueAtUsageLimit`, Claude Code's own setting. Claude Code acts on it only in the terminal.
  - It adds Headroom's auto-continue hook (below), which does the same in the VS Code panel.

  Turning it off sets `autoContinueAtUsageLimit` to false and removes the hook. Under the switch, a line says
  whether the hook is installed, with a link to its log. If the setting is on but the hook is missing, for example
  because you turned it on in the terminal's `/config`, the line says so and has an **Install the hook** button.
  Headroom won't change a settings file that isn't plain JSON.
- **Tell me when a session continues** (`headroom.notifyContinued`). When a session a limit stopped continues by
  itself after the reset, through the hook or Claude Code's own setting in the terminal, a notification names it,
  with an **Open Session** button. Several at once share one notification, with **Show Sessions**.
  It's only for a session that went on in the last 30 minutes, and only one VS Code window shows it.

  <img src="docs/screenshots/notification-continued.png" width="480" alt="The notification after a session continued by itself">

- **Limit alerts** (`headroom.limitAlerts`). A notification when the 5-hour or weekly limit reaches 75% and
  the percentage set in **Almost at the limit at** (`headroom.alertPercent`, 90% by default; the percentage
  Anthropic reports, as in `/usage`), and when the projection says it will run out within 30 minutes, before it
  resets. Each alert shows once per limit window, in one VS Code window. Alerts due at the same time, for example
  when you install Headroom with both limits already over 90%, come as one notification with a sentence per limit.
  It has an **Open Dashboard** button, and **Switch Account** when you have more than one account (see
  [Accounts](#accounts)). Alerts wait until Headroom has read your session files, so a first scan's half-read
  figures can't trigger one. To stop them, turn this switch off.

  <img src="docs/screenshots/notification-alert.png" width="480" alt="A limit alert: the 5-hour limit at 92% and running out, the weekly limit at 91%">

- **Remind me at reset** (`headroom.remindAtReset`). If a paused session still hasn't continued
  `headroom.reminderDelaySeconds` after its reset (2 minutes by default), a notification appears with a
  **Continue** button. Several sessions due at once share one notification, with **Show Sessions** to open the
  Limits tab. A reminder is only for a reset in the last 30 minutes: an older stop, such as one from before you
  installed Headroom, stays in the Limits tab without a notification. When several VS Code windows are open, only one
  shows each reminder. The window that has the session's folder open gets it first.

  <img src="docs/screenshots/notification-reminder.png" width="480" alt="The reset reminder for one session, and for three at once">

- **Continue message** (`headroom.continueMessage`). The text that **Continue** types into the session. The
  default is `Continue`.
- `headroom.historyDays`: how many days of limits the history shows. The default is 7.

### The auto-continue hook

Claude Code's own "continue automatically" works only in the terminal. In the VS Code panel, a session that a limit
stopped stays idle after the reset, with the setting on. Claude Code does run hooks in the panel, though, and a hook
started with `asyncRewake` can wake an idle session. So Headroom adds a hook that runs its script,
`hook/auto-continue.js`, copied to `~/.claude/headroom/auto-continue.js`, at two moments:

- **When a limit stops a session** (`StopFailure`, matcher `rate_limit`).
- **When a session is opened again** (`SessionStart`, matcher `resume`). A hook can only wake the session through
  the Claude Code process that started it. If VS Code restarts or reloads while the hook waits, or Claude Code
  updates, that process is gone, so the session wouldn't continue. When the panel opens the session again, its new
  process runs the hook, which takes the wait over.

The script:

1. Gives up unless `autoContinueAtUsageLimit` is on and the session's last limit stop is still unanswered. For a
   reopened session, it also gives up if the reset was more than 30 minutes ago, since you're likely back by then.
2. Reads the reset time from the limit record in the session's own file.
3. Sleeps until 90 seconds after the reset, and stops early if the Claude Code process that started it closes.
   Every minute it also looks for an [early reset](#early-resets) in the saved figures, and continues at once if
   there is one. A weekly limit resets days later, and a hook can't wait that long: for a reset over 8 hours away it
   only watches for an early reset, for up to 8 hours. It wakes a session early only once per limit window: if it
   hits the limit again, the next run waits for the real reset (when that's within 8 hours). A session reopened after
   an early reset is continued only if its limit stopped it less than 30 minutes before, or if the reset comes while
   it's open.
4. Gives up if the session went on meanwhile, for example because you typed (a slash command such as `/usage`
   doesn't count), or if another run of the hook already woke it for this limit.
5. Otherwise wakes Claude with "Your Claude usage limit has reset. Continue the task you were working on…".

It logs each step to `~/.claude/headroom/auto-continue.log`. Each continue uses your plan like any other message,
and **Tell me when a session continues** tells you when one has gone on.
If VS Code was closed at the reset and the session isn't open, nothing can wake it: **Remind me at reset** asks you
instead.

**What runs the script.** Claude Code's own program can't run scripts, and Node.js may not be installed, so the hook
runs the script on VS Code's own program: VS Code is built on Electron, which runs as plain Node.js when
`ELECTRON_RUN_AS_NODE=1` is set. VS Code's `code` command works the same way. A hook can't set environment
variables, so on Windows the hook starts PowerShell to set it, and on macOS and Linux `/usr/bin/env`. On Windows the
`StopFailure` entry looks like this, and the `SessionStart` one is the same with the matcher `resume`:

```json
"StopFailure": [{
  "matcher": "rate_limit",
  "hooks": [{
    "type": "command",
    "command": "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    "args": ["-NoProfile", "-NonInteractive", "-Command",
      "$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\Program Files\\Microsoft VS Code\\Code.exe' 'C:\\Users\\you\\.claude\\headroom\\auto-continue.js' | Out-Host; exit $LASTEXITCODE"],
    "asyncRewake": true,
    "timeout": 30000
  }]
}]
```

If the editor doesn't allow `ELECTRON_RUN_AS_NODE`, Headroom uses Node.js instead, and says so if neither is there.

**Keeping it working.** Each time VS Code starts, Headroom copies a newer script over the installed one. If the
program the hook runs is gone, for example because VS Code moved, it points the hook at the current one, and it adds
the `SessionStart` entry to a hook installed before it existed. It changes only its own entries, and leaves your
other hooks alone. When you uninstall Headroom, VS Code runs its cleanup script
after the next restart: it removes the hook and the `~/.claude/headroom` folder, and leaves
`autoContinueAtUsageLimit` as it is, since the terminal still uses it. While Headroom stays installed under its
other extension ID (the old `shyam-sangeeth.headroom`, even disabled), the cleanup leaves the hook, since that copy
uses it too.

### Why Continue doesn't send the message

Claude Code lets other extensions open a session with a prompt typed in, but not send one. If the session is
already open in a panel, Claude Code only brings that panel forward and leaves its input alone. To have a session
go on with nobody at the PC, turn on **Continue automatically at usage limit**.

A session that ran in another folder opens in a new window for that folder, because Claude Code opens sessions per
workspace.

## Accounts

<img src="docs/screenshots/accounts.png" width="340" alt="Accounts tab: the active Main account, a Work account, and one not signed in yet">

For more than one Claude account, for example a personal and a work one. Claude Code keeps each account's sign-in
and settings in a folder of its own: `~/.claude` by default, or the folder the `CLAUDE_CONFIG_DIR` environment
variable names. The Claude Code panel uses the folder its own **Environment Variables** setting
(`claudeCode.environmentVariables`) names, and reads that setting each time it starts a session.

### The Accounts tab

Each account has a card with its email, plan and folder, whether **Continue automatically at usage limit** is on
for it, whose chats it lists, and its 5-hour and weekly use from the figures saved in its folder, with when they were
saved. **Check now** runs `/usage` for that account (no tokens), so an account you aren't using shows fresh figures
too.

- **Main** is your default folder, `~/.claude`. Nothing changes until you add another account.
- **Add account** asks for a name, makes a folder for it (`~/.claude-<name>`) and opens a terminal running Claude
  Code there. Sign in in that terminal (Claude Code asks, or type `/login`), then type `/exit`. Claude Code keeps the
  sign-in in that folder itself: Headroom never reads, copies or moves a login.
- **Rename** changes the name Headroom shows. **Remove** takes an account out of Headroom's list and deletes what
  Headroom kept for it (its scan cache). Its folder, with its sign-in, stays on your computer until you delete it.
- **Headroom: Switch Claude Account** and **Headroom: Add Claude Account** do the same from the command palette.

### Switching

**Switch** sets `CLAUDE_CONFIG_DIR` in the panel's **Environment Variables** setting to that account's folder, and
changes nothing else there. No reload is needed:

- New chats, and chats you reopen, use the new account. A chat already open keeps its account and goes on where it
  is, counting against that account's limits.
- Switching back to Main takes the variable out again.
- **Not while Claude is working.** While Claude is in the middle of a reply in any chat, on any account (writing, or
  running a tool), Switch is greyed out and a note names the chat. The alert's **Switch Account** and the command
  palette say so instead of switching. It's free again once the reply ends or you press Esc. A chat that stopped
  mid-reply and hasn't changed for 10 minutes (VS Code closed, for example) no longer counts.
- **From the limit alert:** with more than one account, the alert at the **Almost at the limit at** percentage has a
  **Switch Account** button. With one other account it switches to it; with more, it lists them with their use.
  Nothing switches unless you click.

<img src="docs/screenshots/notification-switch.png" width="480" alt="The limit alert at 96% with a Switch Account button">

### One list of chats

Claude Code keeps chats in the account's folder, so after a switch the panel would list only that account's chats.
Headroom links each added account's chat folders (`projects` and `file-history`) to Main's, so the panel lists
every chat whichever account is active, and a chat you reopen goes on with the active account.

- It does this by itself, for every account you added in Headroom that has no chats of its own yet. Nothing is moved
  or deleted. A folder you set in the panel's setting yourself, or a chat folder that is already a link to somewhere
  else, is left as it is.
- An account that already has chats of its own keeps them, and its card says so. Its chats show only while it's
  active; **Continue** or **Open** on one of them from Headroom switches back to it first.
- Removing an account takes its links away first, so deleting its folder later can't touch Main's chats.

### Whose figures you see

- **Limits are per account.** The plan-limit bars, their estimates and the weekly forecast, usage credits, the tips,
  the limit alerts and the auto-continue switch are the active account's. With more than one account, each of these
  has the account's name beside its title, as it's named in this tab. Each reply counts towards the account that made
  it, even in a shared chat: Claude Code notes the signed-in account in each chat every few replies.
- **Activity covers every account.** Tokens per day, **Where tokens went**, **Models and API cost**, **Biggest
  requests**, the Cache tab (and its status bar countdown) and the limit history add up every account's chats on this
  PC. A chat last used by an account the panel doesn't use now says which, for example "WeatherApp · on Main".
  **Models and API cost** compares the total with all the accounts' plans together (Pro + Pro is $40).
- **Only chats on this PC count** towards charts and estimates. An account's use on other devices shows in its
  percentages, not in the charts; an account whose use this window all happened elsewhere has no chart yet, and its
  limit says so instead.
- **Auto-continue is per account.** Each folder has its own `settings.json`, so turning it on for Main doesn't turn it
  on for another account. When you switch to an account where it's off, the "Switched" message says so, with **Open
  Limits Tab**.
- **Stopped sessions on every account** get the status bar countdown, the reset reminder and the "continued"
  notification, and the Limits tab lists them with the account they're on.

How you use several accounts is up to you and Anthropic's terms for them; Headroom only switches when you choose to.
The terminal's `claude` keeps using whatever folder that terminal has.

## RC (beta)

<img src="docs/screenshots/remote-control.png" width="340" alt="The RC tab: the last 30 days' chats, most recent first, with Remote Control on or a button to turn it on">

Remote Control works on every Claude plan (Pro, Max, Ultra, Team and Enterprise) signed in through claude.ai. It
doesn't work with an API key, through Amazon Bedrock, Google Cloud or Microsoft Foundry, or through a gateway, so
Headroom doesn't offer the tab with API billing. On Team and Enterprise an Owner has to turn Remote Control on in
Claude Code's admin settings first, and the tab says so.

Your chats of the last 30 days, most recent first: each one's title, project, model and when it last replied. Click a
chat to open it in Claude Code. The tab is a beta and is off until you turn on **Remote Control tab** in
[Settings](#beta-features) (**Beta features**); the tab bar then shows **RC**, with a β in a blue circle, after **Usage**.

**● Remote** marks a chat with Remote Control on, so you can go on with it from claude.ai or the Claude app. A chat
counts as on while Claude Code's file for it names a Remote Control link and the Claude process that holds the link
is still running: closing the chat, or VS Code, ends it. A link whose Claude process has gone doesn't count, even
when another program now has its process number, and if several chats name the same link, only the most recent one
shows it.

**+ Remote** on any other chat turns it on with Claude Code's own command. Only the Claude Code panel can do that, so
the button opens the chat with `/remote-control` typed in, and you press Enter. If the chat is open already, Claude
Code only brings its panel forward: type `/remote-control` there yourself. There's no button on a chat that has
Remote Control on, because the same command would turn it off.

Why it's a beta: Claude Code doesn't document where it keeps its open Remote Control links. Headroom reads them from
`replBridgePlaceholders` in `~/.claude.json`, as Claude Code 2.1.341 writes it, so a Claude Code update can stop the
tab working. If that part of the file changes into a form Headroom doesn't know, the tab says it can't tell which
chats have Remote Control on and hides the buttons, rather than guessing.

## Settings

The Settings tab is in five sections. The settings for usage limits (alerts, reminders and continuing automatically)
are on the [Limits](#limit-settings) tab.

### Plan and billing

<img src="docs/screenshots/settings.png" width="340" alt="Settings: Plan and billing, with the billing and plan price Headroom found">

Both show what Headroom found, with **Change** for when it's wrong.

- **Billing** (`headroom.billing`), for example "Claude Pro plan, from your Claude Code sign-in". **Change** offers
  Automatic (the default), A Claude plan, or API billing. Change it only if Headroom got it wrong, for example when
  you use an API key while still signed in to a plan. See [Plans and API billing](#plans-and-api-billing).
- **Plan price** (`headroom.planPrice`), for example "$40 a month: 2 Pro plans (Main and Work) at $20 each": with
  several accounts, all their plans added up. Headroom uses it only for the comparison in **Models and API cost**.
  **Change** opens a field for the price you really pay, for example billed yearly; empty (0) goes back to the US
  list prices. For a plan with no known price (Team, Enterprise) the field shows at once.

### Usage figures

<img src="docs/screenshots/usage-figures.png" width="340" alt="Settings: Usage figures, with the Refresh usage figures switch">

**Refresh usage figures** (`headroom.refreshUsageMinutes`, 5 by default, 0 for off; called **Refresh usage tips**
with API billing). Claude Code saves the plan-limit figures only when it checks your usage, about every half hour.
While you're using Claude Code, the dashboard keeps them at most 5 minutes behind; when you haven't used it since the
last check, it checks every 30 minutes, enough to catch use on claude.ai or another device. To do that it runs Claude
Code's own `/usage` in the background (`claude -p /usage --no-session-persistence`, from your home folder, with no
window). Claude Code answers `/usage` itself: it fetches the figures from Anthropic and saves them, without sending
anything to the model. So it uses no tokens and saves no session. Only one VS Code window runs it at a time. While it
runs, Plan limits says "Updating…".

It also runs:
- as soon as a limit stops a session (at most once a minute), so the figures catch up with the limit;
- every 5 minutes (this setting's interval) while a limit has stopped a session and you haven't dismissed it, even
  when you aren't using Claude Code, so an [early reset](#early-resets) shows soon;
- at least once an hour, for the **Tips** tab and the sign-in warning;
- while the sign-in banner shows, soon after `~/.claude.json` changes (at most every 5 minutes), so the banner goes
  once you've signed in again.

Through Amazon Bedrock, Vertex AI or Foundry there's nothing to fetch, and the section says so.

### API prices

<img src="docs/screenshots/api-prices.png" width="340" alt="Settings: API prices for one model, per million tokens">

**Prices** (`headroom.prices`): what each model costs per million tokens, in US dollars: input, output, writes to the
5-minute and 1-hour cache, and cache reads, plus Haiku 5.5's higher price for a prompt over 100K tokens. It comes
filled in with Anthropic's list prices of 3 Nov 2026, which **Cost** (**Models and API cost** on a plan), **Biggest
requests** and the estimates use. Pick a model and change its figures to match your cloud provider's or a negotiated
price: a changed figure is outlined, the model is marked "changed" in the list, and **Back to list prices** or
**Reset all prices** undoes it. Only the changed models are saved, so later list-price updates still reach the rest.
To add a model, add it by its id to `headroom.prices` in settings.json; Bedrock's and Vertex's spellings of an id
count as the same model. A change reads the session files again to cost every reply, which takes a few seconds.

### Usage sections

<img src="docs/screenshots/usage-sections.png" width="340" alt="Settings: the list of Usage sections, each with a checkbox and arrows to move it">

Which sections the Usage tab shows, and their order (`headroom.usageSections`: the shown sections' keys in order,
`limits`, `credits`, `tokens`, `spend`, `models` and `biggest`). Tick a section to show it, and move it with
↑ and ↓. Hidden sections are listed after the shown ones. **Reset to default** brings back the default set and order.
Plan limits and Usage credits show only with a Claude plan, whatever you choose. Hiding a section only hides it: limit
alerts and the status bar countdowns go on as before.

### Beta features

<img src="docs/screenshots/beta-features.png" width="340" alt="Settings: Beta features, with the Remote Control tab switch">

- **Remote Control tab** (`headroom.remoteControlTab`, off by default): shows the [RC](#rc-beta) tab after **Usage**.
  Remote Control needs a Claude plan, so with API billing the switch is greyed out and the tab doesn't show.

### Other settings

- `headroom.accounts` and `headroom.mainAccountName` hold the accounts you added and Main's name. The Accounts tab
  manages them.

## How it works

Claude Code writes every session to `~/.claude/projects/<project>/<session>.jsonl`, and each subagent's work to
`<session>/subagents/*.jsonl` beside it. With `CLAUDE_CONFIG_DIR` set, these live under that folder instead.

- **Limits.** When a limit stops a session, the file gets a record with `"error": "rate_limit"`. That record holds the
  reset time (`quotaLimits.resetsAt`, in Unix seconds) and the kind of limit (`rateLimitType`, for example
  `five_hour` or `seven_day`).
- **Early resets.** Nothing in the file marks one: the stop keeps its reset time. Only the saved figures show it,
  as the limit's percentage dropping well below 100% before that time (see [Early resets](#early-resets)).
- **How a session went on.** The next prompt in the file shows this. Its `origin.kind` is `human` when you typed it,
  and something else when Claude Code started it.
- **Tokens.** Each reply's assistant record carries its token usage. A streamed reply is written as several records
  with the same message ID, so each reply is counted once. The latest reply's input, cache writes and cache reads are
  the conversation's context.
- **Compaction.** `/compact`, or Claude Code's own compaction near the limit, writes a record with the context's new
  size (`compactMetadata.postTokens`).
- **Accounts.** Every few replies Claude Code writes a `session-owner` record naming the signed-in account, so each
  reply counts towards the account that made it.
- **Whether Claude is working.** Your message or a tool's result starts Claude's turn; a reply that ends without
  calling a tool ends it. Esc and slash commands don't start one.

### Privacy

Headroom sends nothing anywhere and has no telemetry. Everything it shows comes from files Claude Code keeps on
your computer. It never reads your Claude login. The one thing that goes online is Claude Code's own `/usage`
check, which Headroom asks Claude Code to run (see **Refresh usage figures**). Claude Code fetches your usage
figures from Anthropic itself, as it does when you type `/usage`.

What the extension touches:
- It reads the session files, `~/.claude.json` (the usage figures Claude Code saved, your account's type and
  email, to tell a plan from API billing and to name the account in the Accounts tab, and, with the RC tab on, which
  Remote Control links are open) and `~/.claude/settings.json`,
  in each account's folder. It never writes the session files or `~/.claude.json`.
- It reads the environment variables Claude Code runs with (the `env` in `settings.json`, the Claude Code panel's
  **Environment Variables** setting, and VS Code's own), only to find the context window size
  (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) and whether Claude Code runs through a cloud provider
  (`CLAUDE_CODE_USE_BEDROCK` and the like). Through a cloud provider it doesn't run `/usage` at all.
- In `~/.claude/settings.json` it writes only `autoContinueAtUsageLimit` and its own two hook entries, and only when
  you use the switch (or when VS Code starts, to keep an installed hook working). It keeps the hook's script, its log
  and a marker for each limit it woke a session for in `~/.claude/headroom`, with a list of the other accounts'
  folders it installed the hook in, so uninstalling removes it from all of them.
- With more than one account: **Add account** makes the account's folder, and **Switch** writes only the
  `CLAUDE_CONFIG_DIR` entry of the Claude Code panel's **Environment Variables** setting. In an added account with no
  chats of its own, Headroom replaces the empty `projects` and `file-history` folders with links to Main's (see
  [One list of chats](#one-list-of-chats)); removing the account takes the links away again. It never moves or
  deletes a chat.
- It doesn't use your Claude login itself, and sends nothing anywhere. To refresh the plan-limit figures it runs
  Claude Code's own `/usage` (see Settings), and Claude Code does the asking.

How it reads the session files:
- The first time, it reads all the files in the background. That took about 3 seconds for 1.4 GB of session data.
- It remembers what it read in each file, so later it reads only the lines a session adds. It follows the files as
  Claude Code writes them, and checks every file once a minute in case it missed a change.
- What it remembers is saved in its own storage folder (`scan-cache.json`, about 0.5 MB here) every 2 minutes at
  most, and when VS Code closes, so the next start doesn't read everything again.
- **Rescan** in the footer, or **Headroom: Rescan Sessions**, reads everything again.

## Problems and ideas

Report a problem or suggest an idea in [GitHub Issues](https://github.com/Shyam-Sangeeth/Headroom/issues). Say which
version you have (it's in the Extensions view), your operating system, and what you saw. For the auto-continue hook,
the Limits tab links to its log. Leave out your chats' contents and your email address: Headroom never needs them.
Bugs that are already fixed are listed there as closed issues, each with the version that fixed it.

## Building

Building requires Node.js 22 or later (using the extension doesn't).

```
npm install
npm run compile
npm run package          # writes release/headroom-<version>.vsix
code --install-extension release/headroom-<version>.vsix
```

To try it without installing, open this folder in VS Code and press F5.

`npm test` compiles and runs the tests in `test/` with Node's built-in test runner. They cover the hook's
installer and script (including a reopened session and a Claude Code process that closed), the session-file scanner,
the limit estimates and the weekly forecast, the prices and the cost per model, the Limits tab's lists, the alerts,
reminders and "continued" notifications and their texts, the settings edits, the account's billing, the `/usage`
parser, the sign-in recheck, context sizes after a compaction, and several accounts (the folder followed, the panel
setting's edits, the Accounts list, linking chat folders, whose account each reply is, waiting while a chat is busy,
uninstalling from every account), the move from the old extension ID (taking over from the old copy, keeping the
hook), starting the whole extension, and that this README documents every setting and command in package.json.
GitHub Actions runs them on Windows, macOS and Linux for every push and pull request that changes more than docs
(`.github/workflows/test.yml`; a change to this README still runs them).
It also builds the `.vsix` and starts the extension from the unpacked package, so a file left out of the package
fails the run; each run keeps that package as a download for 30 days. Pushing a version tag (`v0.4.3`) runs
`.github/workflows/publish.yml`, which tests and builds that version, publishes it to the Marketplace, creates its
GitHub release and publishes it to Open VSX.
Each test file works in its own temporary folder (through `CLAUDE_CONFIG_DIR`), so the tests never touch your real
Claude Code files.

Helper scripts in `tools/`. The two that read your Claude Code files only read them, and run after
`npm run compile`:

- `scan-test.js` runs the scanner over your session files outside VS Code and prints every limit it finds.
- `real-check.js` prints what each tab would show from your real files (the limits and their estimates, the forecast,
  cost per model, biggest requests, caches, context windows, the Limits tab and the alerts), and how long the scan
  and the view take. `node tools/real-check.js usage` (or `cache`, `limits`, `rc`) prints one tab.
- `screenshot.ps1` redraws the screenshots in `docs/screenshots/`, one per section of this README, from the sample
  data in `tools/preview.html`. It needs Chrome or Edge. The preview takes `?tab=`, `?section=` (which sections of the
  tab to show), `&banner=on`, `?billing=api`, `?provider=bedrock`, `?prices=custom` (with `&priceModel=<id>` for the Settings tab's prices editor), `&change=billing,plan-price` (those
  Settings controls opened, as **Change** does), `&rc=on` (the RC tab; `&rc=unknown` as when its links can't be read)
  and `?theme=light`. The notifications and the status bar are VS Code's
  own, so `tools/notifications.html` draws them with Headroom's texts (`?shot=alert`, `alert-switch`, `continued`,
  `reminder` or `statusbar`).
- `readme-preview.js` renders this README to a local page with the screenshots in place, to check the layout before
  packaging. It prints the page's path.
- `icon.ps1` draws `media/icon.png` again from `docs/logo.svg`.

The Marketplace icon, `media/icon.png`, is 128 px with transparent corners. The activity bar
uses `media/icon.svg`, a one-colour version of it.
