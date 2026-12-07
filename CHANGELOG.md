# Changelog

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
