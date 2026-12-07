# Changelog

## Unreleased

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
