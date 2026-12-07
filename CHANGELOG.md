# Changelog

## Unreleased

- **Weekly limit:** the usual-day bars use each weekday's median, like the typical week in the sentence above them,
  so one heavy week no longer makes them add up to more than the sentence says. The chart's legend names the dashed
  line (**Typical week**) and the band (**Quietest to busiest**). Reading `~/.claude.json` again compares its text
  rather than its times, which on Windows could miss a quick same-size rewrite.

- **The sign-in banner goes soon after you sign in:** it stayed up to an hour, until the next background `/usage`
  run. While it shows, Headroom now checks again within a minute or two of signing in, and the banner has a
  **Check again** link.

- **Fewer notifications at once:** installing Headroom with limits already high could show several notifications
  together: a percentage alert and a run-out alert for each limit, and a reminder for every limit stop of the last 8
  days. Alerts due at the same time now come as one notification, reminders are only for a reset in the last 30
  minutes and several share one notification, and neither shows until the first read of the session files is done.

- **Continuing automatically survives a VS Code restart:** a session stopped by a usage limit didn't continue at the
  reset if VS Code restarted or reloaded while waiting, because the hook could only wake the session through the
  Claude Code process that was gone. The hook now also runs when the panel opens a session again, and takes the
  wait over there; a hook whose Claude Code process has closed stops instead of waiting for nothing. Headroom adds
  the new hook entry by itself when VS Code starts.

- **New icon:** a usage line rising toward a limit line, with room left under it, in place of the stopwatch. The
  README has a screenshot beside each section it describes, and of the alerts, the reset reminders, the status bar
  items and the sign-in banner.
- **For developers:** `tools/real-check.js` prints what each tab would show from your real files, read-only, with
  timings (it replaces `usage-test.js`); `tools/readme-preview.js` renders the README locally; `tools/icon.ps1` draws
  the icon from `docs/logo.svg`; `tools/screenshot.ps1` draws one picture per README section.

- **Plans and API billing:** Headroom works out from Claude Code's sign-in whether you're on a Claude plan (Pro, Max,
  Team, Enterprise) or API billing. With API billing it hides the plan limits, usage credits and the Limits tab, calls
  the cost section **Cost** (about what Anthropic bills), shows each big request's cost, and runs /usage only hourly
  for the tips. Team and Enterprise are named. A new **Billing** setting overrides the detection.

- **Fixes:** the auto-continue hook now reads a Claude Code settings file saved with a byte-order mark (before, it
  took auto-continue as off), and a slash command such as `/usage` typed while waiting no longer stops it from
  continuing the session. When a limit resets, the panel redraws once instead of every second until new figures
  come. The weekly run-out alert says "at your usual pace" when it uses the forecast. Two VS Code windows can no
  longer both start the background /usage run. Old alert and reminder markers are deleted after 30 days, and
  a running /usage stops when VS Code closes. The panel isn't rebuilt while it's hidden. A period menu no longer
  closes by itself while Claude Code is working: new figures wait until you've chosen. A session file that fails to
  read partway is no longer counted twice. While Claude Code writes, the panel is rebuilt once per burst of lines
  instead of three times per line, and Claude Code's 200 KB config file is read again only when it changes. When
  /usage runs only for its tips (as with API billing), a failing run is tried again after an hour, not every few
  minutes.
- **Less disk writing:** the scan cache (about 0.5 MB) moved from VS Code's shared extension state to a file of its
  own, saved at most every 2 minutes instead of seconds after every reply. A refresh setting under a minute counts
  as a minute.

- **Context windows:** the Cache tab lists each conversation used in the last 7 days with how full its context
  window is, its model and when it was last used.
- **Limit settings moved to the Limits tab:** continuing automatically at usage limit, limit alerts, the reset
  reminder and the continue message. The Settings tab keeps the usage refresh and the plan price.
- **Models and API cost:** a new Usage section with which models did the work today, in the last 7 days or in the
  last 30, and what the same requests would cost at Claude API list prices, split by kind of token. A line compares
  it with your plan's price (the new **Plan price per month** setting, or the plan's US price).
- **Estimates use each model's real prices:** each reply is weighted by its own model's API price, so cache reads on
  Opus 5.5 count at 0.05× an input token, not 0.1×. Headroom reads every session file again once after the update.
- **Weekly forecast:** with 2 weeks or more of session files, the weekly limit's estimate uses your usual week (the
  same days and hours of your last 2 to 4 weeks) instead of the last day's pace. The chart shows a band from your
  quietest past week to your busiest, and bars show your usual day. The weekly run-out alert uses it too.
- **Biggest requests:** a new Usage section with the 8 largest single requests of the last 7 days, each with its share
  of the week, what kind of request it was and what made it big. A line says when most of them were reloads after a
  break. Click one to open its session. Headroom reads every session file again once after the update.
- **Cache tab:** each conversation's cache countdown moved from the Usage tab to a tab of its own. The status bar's
  cache countdown opens it, and the reset countdown opens the Limits tab.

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
