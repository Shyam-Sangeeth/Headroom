# Changelog

## Unreleased

### Changed

- **Open VSX:** Headroom is on [Open VSX](https://open-vsx.org/extension/shyam-sangeeth/headroom-for-claude-code) too,
  from 0.5.1, so Cursor, Windsurf, VSCodium and other editors built on VS Code can install it. It has been tested in
  VS Code only.
- **Easier to find:** searching the Marketplace or Open VSX for "anthropic", "limits", "cost" or "context window" now
  finds Headroom.

## 0.5.1

### Fixed

- **Early resets:** when a limit was reset before its time (Anthropic's one free reset, or an early reset for
  everyone), Headroom went on treating the session as stopped until the original reset, days later for a weekly
  limit: the bar at 100%, the countdown, the reminder, and the hook waiting (or giving up on a reset over 8 hours
  away). Now figures fetched after the stop that show the limit under 90% count as a reset, from the first time
  Headroom sees them. The bar shows the real figure; the card and the limit history say "Reset early at …"; the
  status bar says the session can continue; the reminder comes, and so does the notice when the session continues;
  the estimates, chart and alerts count from the reset. The hook checks the figures every minute and continues the
  session at once. While a limit has stopped a session on the active account, its figures are fetched every 5 minutes
  even when Claude Code isn't in use, so an early reset shows within about that long. (#35)

## 0.5.0

### Added

- **Usage sections:** show or hide each Usage section, move it up or down, and collapse it to a one-line summary,
  from the ⋯ on its heading or **Usage sections** in Settings (`headroom.usageSections`). By default every section
  shows, as before. Collapsed sections stay collapsed after VS Code restarts. (#24)
- **Where tokens went:** MCP tools, Skills and Other tools open to list each server, skill or tool, with its tokens
  and what they would cost at API prices, cache reads left out like the tokens. Until now only a tooltip showed them:
  the five largest, by tokens. (#26)
- **RC tab (beta),** after Usage, off until you turn on **Remote Control tab** under **Beta features** in Settings
  (`headroom.remoteControlTab`): your chats of the last 30 days, with whether Remote Control is on. Click a chat to
  open it; **+ Remote** opens a chat with `/remote-control` typed in, so pressing Enter turns it on. Remote Control
  needs a Claude plan, so with API billing the switch is greyed out; on Team and Enterprise the tab says an Owner has
  to turn it on first. (#22)

### Changed

- **Settings** is in sections: Plan and billing, Usage figures, API prices, Usage sections and Beta features.
- **Billing** and **Plan price** show what Headroom found, for example "Claude Pro plan, from your Claude Code
  sign-in" and "$40 a month: 2 Pro plans (Main and Work) at $20 each", with **Change** to set them yourself. Until now
  they were a dropdown and a field, as if they had to be filled in.
- **Shorter notes** under Where tokens went and Models and API cost.

### Fixed

- **Tokens:** a reply whose tool call had an input object containing the marker text of an account or compaction
  record (for example an MCP tool's `"type": "session-owner"` argument) was taken for that record, and its tokens,
  cost and model weren't counted. Session files are read again once. (#34)

## 0.4.5

### Added

- **Prices** in the Settings tab (`headroom.prices`): each model's prices per million tokens, filled in with
  Anthropic's list prices, for Cost, Biggest requests and the estimates. Pick a model and change its figures to match
  a cloud provider's or a negotiated price; changed figures are outlined and can be put back. Only changed models are
  saved. A model can be added in settings.json. A change costs every reply again.

### Fixed

- **Context windows** measured every conversation against its model's full window (1M on most models), so with a
  smaller auto-compact window set, a conversation that `/context` showed as 12% full showed as 6%. Headroom now uses
  the same window as Claude Code: `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (from Claude Code's settings, the Claude Code
  extension's environment variables or VS Code's environment), else the `autoCompactWindow` setting for the model or
  for all models, but never more than the model's own window. Each account's conversations go by that account's
  settings, and a value of the variable Claude Code wouldn't accept leaves the settings in charge. (#30)
- **Claude Code through Amazon Bedrock, Google Vertex AI or Microsoft Foundry:** the Accounts tab said "Not signed
  in" and offered to sign in, and Headroom ran Claude Code's `/usage` every hour for tips that need a Claude sign-in.
  Such an account now counts as API billing, its card names the provider, `/usage` doesn't run, and the Tips tab says
  why it has no tips. Switching to such an account no longer says it isn't signed in, its chats keep counting when
  another account is active, and tips or a sign-in banner left from an earlier Claude sign-in go away. (#31)
- The plan price field read a decimal comma as nothing: "17,99" became $1,799 a month. It now takes "17,99" and
  "17.99" alike, and puts back what was there for anything that isn't a number. (#33)
- Models named the way Amazon Bedrock and Google Vertex AI name them (`us.anthropic.claude-sonnet-5-5`,
  `anthropic.claude-haiku-5-5-20261101-v1:0`, `claude-sonnet-5-5@20261101`) and with a `[1m]` suffix are now known
  models (GovCloud's `us-gov.` too), with their prices, names and context windows, instead of "price unknown".
  Session files are read again once after the update, so replies scanned before are costed at the right model's
  prices. (#32)

### For developers

- `tools/preview.html` takes `?provider=bedrock` (Claude Code through Amazon Bedrock), `?prices=custom` and
  `&priceModel=<id>`.
- The environment Claude Code runs with, the context window and the provider are worked out in modules the tests
  load (`provider.ts`, `contextWindow.ts`), with tests; 135 in all.

## 0.4.4

### Fixed

- **Moving from the old extension ID:** the old copy's cleanup (0.4.1 and earlier) runs at the next full restart of
  VS Code, after the switch to the new copy, and turned **Continue automatically at usage limit** off in every
  account, with nothing to say so. Headroom now notes which accounts had it while the old copy is still on disk, and
  turns it back on there once the old copy has gone. Stopped sessions you dismissed under the old ID show again until
  their reset: VS Code keeps that list per extension ID. (#15, #20)
- If **Uninstall Older Copy** failed, for example because another window had already uninstalled it, Headroom
  stayed stopped without a word. It now says what to do, or goes straight to the reload. (#16)
- On the weekly chart with a forecast, the tooltip past the point where your usual week runs out said "About 100%
  used by …" instead of "Limit reached at about …". (#18)

### For developers

- The publish workflow can be re-run after a later step failed: `vsce publish --skip-duplicate` goes on when the
  version is already on the Marketplace. (#17)
- `test/docs.test.js` fails when a setting or command in package.json isn't in the README.
- The tests don't run for a push that changes only docs (Markdown files other than the README, and `docs/`).
- Bugs are tracked as GitHub issues; each fixed one above links its issue.

## 0.4.3

### Changed

- **Clearer tooltips.** On the usage charts the first line says what the figure means and when: "37% used at
  2:19 pm", "About 79% used by 4:03 pm" (with what the estimate is based on below it), or "Limit reached at about
  4:52 pm". A chart whose limit is already reached gives the time it was reached and when it resets. The token
  tooltips say "Cache reads: … (not counted in the total)" the same way everywhere, and the click hints say what a
  click does.

### Fixed

- A chart's tooltip showed "null" under the time on the 5-hour chart, and on the weekly chart before now or without a
  forecast, where the line for your past weeks' range is left out. (#13)
- A tooltip near the panel's right edge shrank to the space left there, and its text became unreadable. It now keeps
  its width and sits to the left of the pointer when there's no room on the right. (#14)

### For developers

- Releases publish to the Marketplace from GitHub Actions (`.github/workflows/publish.yml`) when a version tag is
  pushed, through the Marketplace's trusted publishing: no access token is stored anywhere. `@vscode/vsce` is now
  4.1, which needs Node.js 22 or later to build the package.

## 0.4.2

### New

- **On the VS Code Marketplace** as "Headroom for Claude Code": search for it in the Extensions view, and VS Code
  keeps it up to date. The README's Installing section says how.

### Changed

- **A new extension ID:** `shyam-sangeeth.headroom-for-claude-code`, since the Marketplace already had an extension
  named `headroom`. The settings, commands and panel keep their names. If the old copy (`shyam-sangeeth.headroom`,
  from a `.vsix`) is still installed, the new one offers to uninstall it and waits until it's gone, since both can't
  run at once. It then copies over the old copy's data (the scan cache, the usage report and which alerts were
  already shown). Uninstalling a copy now leaves the auto-continue hook alone while Headroom stays installed under
  its other ID; 0.4.1 and earlier didn't know about that, so check that **Continue automatically at usage limit** is
  still on after removing one of them.

### For developers

- The tests run on Windows, macOS and Linux with GitHub Actions for every push and pull request. All of them pass on
  macOS and Linux, the first time they ran there. Each run also builds the `.vsix`, starts the extension from the
  unpacked package, and keeps the package as a download. The README shows a tests badge.
- `npm run package` writes `release/headroom-<version>.vsix` and removes older packages there, so the folder holds
  only the latest.

## 0.4.1

### Fixed

- Headroom 0.4.0 didn't start: its panel stayed empty. A new test starts the whole extension, so a crash on start
  fails the tests before a release. (#12)

## 0.4.0

### New

- **Cache tab:** each conversation's cache countdown moved from the Usage tab to a tab of its own. The status bar's
  cache countdown opens it, and the reset countdown opens the Limits tab.
- **Context windows:** the Cache tab lists each conversation used in the last 7 days with how full its context
  window is, its model and when it was last used.
- **Models and API cost:** a new Usage section with which models did the work today, in the last 7 days or in the
  last 30, and what the same requests would cost at Claude API list prices, split by kind of token. A line compares
  it with your plan's price (the new **Plan price per month** setting, or the plan's US price).
- **Biggest requests:** a new Usage section with the 8 largest single requests of the last 7 days, each with its share
  of the week, what kind of request it was and what made it big. A line says when most of them were reloads after a
  break. Click one to open its session.
- **Weekly forecast:** with 2 weeks or more of session files, the weekly limit's estimate uses your usual week (the
  same days and hours of your last 2 to 4 weeks) instead of the last day's pace. The chart shows the typical week
  dashed through a band from your quietest past week to your busiest, and bars show a typical Monday to Sunday (each
  weekday's median). The weekly run-out alert uses it too.
- **Plans and API billing:** Headroom works out from Claude Code's sign-in whether you're on a Claude plan (Pro, Max,
  Team, Enterprise) or API billing. With API billing it hides the plan limits, usage credits and the Limits tab, calls
  the cost section **Cost** (about what Anthropic bills), shows each big request's cost, and runs /usage only hourly
  for the tips. Team and Enterprise are named. A new **Billing** setting overrides the detection.
- **Check again** in the sign-in banner checks at once whether the warning is gone.
- **Accounts tab:** your Claude accounts side by side, each its own Claude Code folder, with its email, plan, 5-hour
  and weekly use, whether continuing automatically is on for it, and which one the Claude Code panel uses. **Add
  account** makes a folder and opens a terminal to sign in there; **Switch** points the panel at another account for
  new and reopened chats, with no reload; **Check now** fetches an account's figures even when it isn't active.
  **Headroom: Switch Claude Account** and **Headroom: Add Claude Account** in the command palette. Headroom never
  reads or copies a sign-in.
- **One list of chats:** Headroom links each added account's chat folders to Main's (when it has no chats of its own),
  so the panel lists and reopens every chat whichever account is active.
- **Limits per account, activity combined:** the plan limits, their estimates, credits, tips and alerts are the
  active account's own, counted reply by reply from the account Claude Code notes in each chat, so shared chats
  don't mix them up. Tokens per day, where tokens went, models and cost, biggest requests, the Cache tab and the
  limit history add up every account's chats on this PC, naming the account of a chat that isn't the active one, and
  the cost is compared with all the accounts' plans together. With more than one account, what belongs to one
  account carries its name in a pill.
- **Stopped sessions on every account** get the countdown, the reminder and the "continued" notification, named with
  their account. Switching waits while Claude is in the middle of a reply in any chat. The "Switched" message says
  when continuing automatically is off for the new account.
- **Your own alert percentage:** **Almost at the limit at** (Limits tab) sets when the alert says a limit is almost
  reached, 90% by default. With more than one account, that alert has a **Switch Account** button.
- **Tell me when a session continues:** when a session a limit stopped continues by itself after the reset (through
  the hook, or Claude Code's own setting in the terminal), a notification names it, with **Open Session**. Before,
  a session the hook continued went on silently, and only one that didn't continue got a notification. On by
  default, in the Limits tab.
- Settings is now the ⚙ at the end of the tab bar, so the six tabs fit a sidebar on one line.
- **Next-update timer:** Plan limits, Usage credits and the Tips tab show a timer beside "Updated at" (**↻ 4:08**)
  counting down to the next background `/usage` run.
- **New icon:** a usage line rising toward a limit line, with room left under it, in place of the stopwatch.

### Changed

- **No Turn Off Alerts button:** the limit alerts have only **Open Dashboard** (and **Switch Account**). One click
  on it turned every alert off for good; the **Limit alerts** switch in the Limits tab does that now.
- **Limit settings moved to the Limits tab:** continuing automatically at usage limit, limit alerts, the reset
  reminder and the continue message. The Settings tab keeps billing, the usage refresh and the plan price.
- **Estimates use each model's real prices:** each reply is weighted by its own model's API price, so cache reads on
  Opus 5.5 count at 0.05× an input token, not 0.1×.
- **Fewer notifications at once:** alerts due at the same time come as one notification with a sentence per limit.
  Reminders are only for a reset in the last 30 minutes, and several due at once share one notification with
  **Show Sessions**. Neither shows until the first read of the session files is done. Installing Headroom with limits
  already high used to show a percentage alert and a run-out alert for each limit, and a reminder for every limit
  stop of the last 8 days.
- **The sign-in banner goes soon after you sign in:** while it shows, Headroom checks again within a minute or two
  of a change to `~/.claude.json` (signing in rewrites it). Before, it stayed up to an hour.
- **Less disk writing:** the scan cache (about 0.5 MB) moved from VS Code's shared extension state to a file of its
  own, saved at most every 2 minutes instead of seconds after every reply.
- **Less work while Claude Code writes:** the panel is rebuilt once per burst of new lines instead of three times
  per line, isn't rebuilt while it's hidden, and Claude Code's 200 KB `~/.claude.json` is parsed again only when its
  text changes.
- **README:** a screenshot beside each section it describes, and of the alerts, the reset reminders, the status bar
  items and the sign-in banner.
- Headroom reads every session file again once after the update, for the new per-model and per-day figures.

### Fixed

- **Several accounts** (from a code review):
  - When linking the active account's chats to Main's failed, its figures stopped updating until VS Code restarted.
    (#2)
  - A Claude Code folder set by hand in the panel's setting, not added in Headroom, was linked to Main's chats too. So
    was a chat folder that was already a link of your own, and a folder Headroom couldn't read counted as empty. (#3)
  - Removing an account whose linking stopped halfway left its link to Main's chats in the folder you're told to
    delete. (#4)
  - The empty folder replaced by a link is checked again just before it's deleted, and only empty folders are
    deleted. (#5)
  - **Models and API cost** compares with the plans of every account, also those sharing Main's chats. (#6)
  - The background `/usage` run and the ↻ timer count the same replies again, so they no longer drift apart. (#7)
  - **Check now** on the active account shows "Checking…" while it runs. **Continue**'s tooltip says whether it
    switches account, and a session's account is found by its id, so two accounts with the same name can't be mixed
    up. (#8)
- When several sessions stopped by the same limit woke at the same moment, one of them could stay paused. (#9)
- Two VS Code windows could both run `/usage` when its lock was old. (#10)
- On macOS and Linux, a `~/.claude/settings.json` that is a link (a dotfiles setup) stays a link when Headroom changes
  it. (#11)
- **Context windows after /compact:** a compacted conversation kept showing its size from before the compaction
  until its next reply. It now shows the new size as soon as the compaction ends. (#1)
- **Continuing automatically after a VS Code restart:** a session stopped by a usage limit didn't continue at the
  reset if VS Code restarted or reloaded while waiting, because the hook could only wake the session through the
  Claude Code process that was gone. The hook now also runs when the panel opens a session again and takes the wait
  over there, and a hook whose Claude Code process has closed stops instead of waiting for nothing. Headroom adds
  the new hook entry by itself when VS Code starts.
- The auto-continue hook reads a Claude Code settings file saved with a byte-order mark (it took auto-continue as
  off), and a slash command such as `/usage` typed while waiting no longer stops it from continuing the session.
- **Weekly limit:** the usual-day bars no longer add up to more than the forecast's sentence when one past week was
  much heavier (they were means; now they're medians, like the typical week). The chart's legend names the dashed
  line (**Typical week**) and the band (**Quietest to busiest**).
- When a limit resets, the panel redraws once instead of every second until new figures come.
- The weekly run-out alert says "at your usual pace" when it uses the forecast.
- Two VS Code windows can no longer both start the background /usage run, and a running /usage stops when VS Code
  closes. When /usage runs only for its tips (as with API billing), a failing run is tried again after an hour, not
  every few minutes. A refresh setting under a minute counts as a minute.
- A period menu no longer closes by itself while Claude Code is working: new figures wait until you've chosen.
- A chart's tooltip no longer stays stuck on screen when the panel redraws while you hover it.
- The panel keeps your choices when you switch the sidebar to another view and back: the period and session in
  **Where tokens went**, the period in **Models and API cost**, **Show as table** and the collapsed limit history.
  Before, only the tab was kept. A chosen day is kept by its date, so after midnight it's still the same day.
- **Context windows** takes a conversation's model from its own replies, so a subagent's reply on another model in
  the same session file can't change the window it's measured against.
- A session file that fails to read partway is no longer counted twice.
- Old alert and reminder markers are deleted after 30 days. If their folder goes missing, it's made again: before, a
  missing folder silenced every alert and reminder from then on. A hook still waiting when Headroom is uninstalled
  no longer makes its folder again.
- With no tokens yet (a fresh install), the tokens chart shows only its 0 line instead of an axis labelled 0, 1, 1,
  and a small scale's halfway label is exact. With API billing, the empty Tips tab names its setting as it's called
  there (**Refresh usage tips**).
- Reading `~/.claude.json` again compares its text rather than its times, which on Windows could miss a quick
  same-size rewrite.
- A limit whose use all happened on another device (an account just added here, for example) showed no chart and no
  word why. It now says the chart and estimates come from this PC's chats, and the weekly limit says when its
  usual-week forecast starts (2 weeks after the account's first chat here).

### For developers

- `tools/real-check.js` prints what each tab would show from your real files, read-only, with timings (it replaces
  `usage-test.js`); `tools/readme-preview.js` renders the README locally; `tools/icon.ps1` draws the icon from
  `docs/logo.svg`; `tools/screenshot.ps1` draws one picture per README section, with `tools/notifications.html` for
  VS Code's notifications and status bar items.

## 0.3.0

The first public release.

- **Usage tab:** how much of the 5-hour and weekly limits is left, with a chart and estimates of how long each lasts
  at your pace; usage credits; tokens per day; where tokens went, by kind of work and by session; and each
  conversation's cache expiry.
- **Tips tab:** the tips from Claude Code's `/usage`.
- **Limits tab:** sessions a usage limit stopped, with a countdown to the reset, and the limit history.
- **Continue automatically at usage limit:** Claude continues the task after the limit resets, in the VS Code panel
  as well as the terminal, through a hook Headroom installs and removes.
- **Limit alerts** at 75% and 90%, and before the limit runs out at your current pace.
- A limit is shown as reached as soon as it stops a session.
- The usage figures refresh every 5 minutes while you use Claude Code, without using tokens.
