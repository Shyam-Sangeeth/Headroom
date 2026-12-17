# Headroom

A VS Code extension (TypeScript, no runtime dependencies), MIT-licensed, named
Headroom since 2026-12-07 (it was "Claude Dashboard", extension ID `shyam-sangeeth.claude-dashboard`). It is public
on GitHub (Shyam-Sangeeth/Headroom) since 2026-12-07, released there as a `.vsix` since 0.4.0 (2026-12-09), and on
the VS Code Marketplace since 0.4.2 (2026-12-09; see "Releasing"). There it is "Headroom for Claude Code", ID
`shyam-sangeeth.headroom-for-claude-code` (`name` in package.json): the Marketplace refused both the display name
"Headroom" and the name `headroom`, which another publisher's extension has, so names are unique across publishers.
Until 0.4.2 the ID was `shyam-sangeeth.headroom`. Settings, commands, the panel and the hook folder keep "headroom".
`src/oldCopy.ts` handles the old ID: `activate` stops and offers to uninstall a copy still installed under it (both
register the same commands), copies its storage folder over once (`copyOldStorage`), and the uninstall script leaves
the hook alone while a copy under the other ID stays installed (`otherCopyInstalled`, which reads the extensions
folder and its `.obsolete` file; a disabled copy counts, since its folder stays). The uninstall script of 0.4.1 and
earlier has no such guard and runs at the next full restart of VS Code, after the new copy has started, taking the
hook out of every folder. So while an old-ID folder is on disk the new copy notes where the hook is
(`noteHookedFolders`, `hook-restore.json` in its storage), and once it has gone puts the hook back there
(`watchOldCopyHooks` in `extension.ts`, every minute; `restoreHooks`, which works in each account's folder through
`inConfigDir`). Turning the switch on or off drops the note: the user's choice wins. Dismissed stopped sessions
don't carry over: `globalState` is per extension ID. It has six tabs, and a seventh in beta:
- **Usage:** plan-limit meters with charts and estimates (the weekly one from your usual week), usage credits, tokens
  per day, where tokens went (by kind and by session), models and API cost, and the biggest requests. Since
  2026-12-10 (#24) each section can be hidden, moved and collapsed to a one-line summary: `headroom.usageSections`
  lists the shown keys in order (`usageSections` and `USAGE_SECTIONS`/`DEFAULT_USAGE_SECTIONS` in `usageView.ts`;
  `dashboard.js` and package.json repeat both lists, and `views.test.js` checks they agree). The default is all six
  (the user's choice on 2026-12-10; #24 had left out Where tokens went and Biggest requests). Collapsed sections live
  in `globalState` (`collapsedSections`), not the panel's state, so they survive a restart.
  `decorateSection` in `dashboard.js` adds ▾ and ⋯ to the heading, and `sectionSummary` gives each summary line from
  data the panel already has. Move up and Move down swap with the next section the tab draws (`moveSection`'s
  `among`), and the panel sends the whole collapsed list (`collapsedSections` in `usageView.ts` checks it). A
  `data-focus` key on a control gets it the focus back after `render()` rebuilds the panel, only while the panel has
  the focus (`document.hasFocus()`), so a state push never takes it from where the user is typing. The Settings tab lists the sections (`usageSectionsSettings`). The preview shows every
  section unless `&sections=` says otherwise, and takes `&collapsed=` and `&menu=` for the screenshots.
- **Cache:** each conversation's cache expiry (since 2026-12-07; it was the last Usage section), and below it each
  conversation of the last 7 days with how full its context window is (`contexts`: `cacheStates` over 7 days, with
  the model and `contextWindowOf` from `prices.ts`). The status bar's
  cache countdown opens it, and the reset countdown opens Limits (`headroom.show` takes the tab).
- **Tips:** the tips from Claude Code's `/usage`.
- **Limits:** sessions a limit stopped, with a countdown to the reset; the limit settings (the auto-continue switch,
  which is Claude Code's `autoContinueAtUsageLimit` plus Headroom's hook, limit alerts, the reset reminder and the
  continue message, moved from Settings on 2026-12-07); and the limit history.
- **Accounts** (since 2026-12-08): the user's Claude accounts side by side, which one the panel uses, Switch, Add
  account (sign-in terminal), Rename, Remove, Check now. See "Several accounts" below.
- **RC** (beta, since 2026-12-11, from Sain's #23 for issue #22): off until `headroom.remoteControlTab` is on, then
  shown after Usage as "RC" with a β in a blue circle (`.beta-mark`). The last 30 days' chats (`chatList` and `CHAT_DAYS` in `usageMath.ts`) with
  whether Remote Control is on, and "+ Remote" on the others. The user asked for its own tab rather than a Usage
  section. Off, `state().remoteControl` is null and Headroom doesn't read the links. See "Remote Control" below.
- **Settings** (the ⚙ at the end of the tab bar, so six tabs fit 316 px; seven fit with `.tabs.tight`), in five
  sections since 2026-12-11 (the user asked for categories): Plan and billing (`planSettings`: billing and the plan
  price as text with a Change link that opens the control, `billingFound`, `planPriceFound`, `changeLink`: Headroom
  knows both, so they shouldn't look like questions; the price is each signed-in plan's US price added up,
  `state().planPrices`), Usage figures (`refreshSettings`, the background /usage run), API prices
  (`pricesSettings`), Usage sections, and Beta features (`betaSettings`: the Remote Control tab switch, and any
  later beta's). The screenshot script picks them by number (`section=1` and so on), one picture each.

With API billing (`readAccount` or `headroom.billing`) the plan-limit sections, usage credits, the Limits tab, the
alerts, reminders and the reset countdown are hidden, and "Models and API cost" is called "Cost".

The auto-continue hook (below) continues a session in the VS Code panel after a limit resets. The extension installs
it, keeps it current and removes it. The user plans to publish Headroom, so nothing may assume this PC: no fixed
paths, no Node.js, and macOS and Linux must work too.

The README describes it for the user. Keep it current. Each README section that shows part of the view has its own
screenshot in `docs/screenshots/` (26 on 2026-12-11, one per section rather than one tall picture per tab):
redraw them with `tools/screenshot.ps1` when the view changes, which renders `tools/preview.html?tab=..&section=..`
and cuts each to its content (`-Only limits-early,limits` redraws just those). A new README section with a picture means a new line in the script's list. VS Code's
own notifications and status bar items can't come from the panel's preview, so `tools/notifications.html?shot=..`
draws them in Dark Modern colours with Headroom's texts: keep it in step with `alertNotice`, `continuedText`,
`reminderText` and `pausedStatus` when those change. The sample data uses the current time, so a redraw changes
every picture's clocks: commit only the pictures whose view changed.

Layout:
- `src/scanner.ts` reads `~/.claude/projects/*/*.jsonl` and `*/<session>/subagents/*.jsonl`: limit records, titles,
  how each limit was followed, tokens per 10-minute bucket, each chat's context (from its latest reply or
  compaction), which account wrote each reply (`owners`) and whether Claude is mid-turn (`turnOpen`).
- `src/claudeDir.ts` says which Claude Code folder Headroom follows (`claudeHome`, `claudeConfigFile`): the active
  account's, set by `setActiveConfigDir`. Everything that reads Claude Code's files asks it; never build
  `~/.claude` or `~/.claude.json` paths anywhere else.
- `src/accounts.ts` lists the accounts (`listAccounts`: Main, then `headroom.accounts`, then a folder set in the
  panel's setting by hand), reads which folder the panel uses (`activeConfigDir`), edits only the
  `CLAUDE_CONFIG_DIR` entry of `claudeCode.environmentVariables` (`withConfigDir`), and links an account's chat
  folders to Main's (`historyState`, `shareHistory`, `unshareHistory`). No vscode import.
- `src/claudeUsage.ts` reads the plan-limit figures Claude Code saves in `~/.claude.json` (or a given account's), and
  the account (plan, email, signed in, `accountUuid`).
- `src/prices.ts` holds the Claude API list prices per model and the plans' US prices (no vscode import).
- `src/usageMath.ts` holds the Usage tab's sums and estimates, and `spendByKind` for "Where tokens went".
- **Where tokens went:** the scanner sorts every request into kinds (`kindOfTool`, `kindsOfReply` in `scanner.ts`).
  Output tokens go to what the reply did: a tool's kind, or `reply`. Input, cache writes and cache reads go to what
  fed the request (`feed`): `prompt` after a user message, or the kind of the previous reply's tool. A request whose
  cache writes exceed both its cache reads and 20K tokens is a `reload`. Subagent files count entirely as `agent`.
  Kinds are kept in 15-minute blocks, so every timezone's midnight falls on a block edge and the day totals match
  the daily chart exactly (checked on 2026-12-07). `spendByKind` groups `mcp:<server>`, `skill:<name>` and `tool:<name>` into
  `mcp`, `skills` and `tools`, each with `items` (tokens and cost, the sixth figure of `Tokens`); since 2026-12-10
  (#26) those rows open in the panel to list every item (`spendOpen` in the panel's state). A kind's cost leaves out
  its cache reads, as its tokens do (`readCost` in `kindsOfReply`, `CACHE_VERSION` 15): with them, an MCP server's
  cost was mostly the conversation read again after its result. It doesn't import vscode, so `tools/real-check.js` can
  run it on the real files.
- **Biggest requests:** the scanner keeps each file's 8 largest requests (by input + output + cache writes) per local
  day (`top`, `topOf`), with what fed them and the break since the conversation's previous request. Per day, not per
  file: a session file can run for weeks, and its all-time biggest crowded out this week's (found on 2026-12-07 on a
  long session file). `biggestRequests` in `usageView.ts` merges them for the Usage tab. Changing what the scanner
  keeps means raising `CACHE_VERSION`, which re-reads every session file once (a few seconds for a gigabyte or two of
  session files). The cache is `scan-cache.json` in the extension's global storage (in globalState until 2026-12-07,
  which VS Code loads into every window), saved at most every 2 minutes and on dispose.
- **Models and API cost:** the scanner keeps each file's use per 15-minute block and model id (`models`, `modelsOf`):
  input, output, 5-minute writes, 1-hour writes, reads, replies and dollars. `spendByModel` sums it; `modelsView` in
  `usageView.ts` adds today, 7 days and 30 days, and the plan price: `headroom.planPrice`, or `PLAN_PRICES` in
  `prices.ts` by the plan name in `~/.claude.json` (Pro $20, Max 5x $100, Max 20x $200, from Anthropic's help center
  on 2026-12-07). When Anthropic changes prices, update `prices.ts` and `PRICES_AS_OF`.
- `src/claudeSettings.ts` reads and edits `~/.claude/settings.json` (`updateSettings` keeps everything it doesn't
  change, and refuses a file that isn't plain JSON).
- `src/autoContinueHook.ts` installs, refreshes and removes the hook entries (`StopFailure` and `SessionStart`; see
  the facts below), and copies `hook/auto-continue.js` to `<Claude folder>/headroom`. Our entry is the one whose JSON
  mentions `headroom/auto-continue.js` (or the old hand-installed `headroom-auto-continue.js`). `src/uninstall.ts` is
  the `vscode:uninstall` script. Neither imports vscode.
- `src/limitList.ts` builds the Limits tab's lists (paused sessions, history), the status bar countdown, and the
  reset reminders' timing (`reminderDueAt`, `reminderDueNow`: only for a reset in the last 30 minutes) and text,
  and the "continued" notification for a session that went on by itself after its reset (`autoContinued`,
  `continuedText`, since 2026-12-08: until then a hook that worked gave no sign, only one that failed a reminder);
  `src/usageView.ts` builds the Usage tab's data, the limit alerts (`alertNotice` joins the ones due at once into one
  notification) and the cache warning; `src/onceMarkers.ts` holds the marker files that show each reminder and alert
  once, in one window. None imports vscode.
- `src/extension.ts` holds only the VS Code side: the webview view, status bar items, dialogs, reminder timers and
  the wiring. What they show comes from the modules above.
- `media/` holds the webview's script, styles and the activity bar icon. The webview has no
  `retainContextWhenHidden`: VS Code unloads it when hidden, and the extension posts the state again when it's shown
  (it doesn't post to a hidden view). So the panel's own choices (tab, periods, session, table view, collapsed
  history) live in `vscode.setState`, saved by `remember()` at the end of every `render()` and read from `saved` at
  load. A new choice in the panel goes there too, or it resets every time the sidebar switches view (found on
  2026-12-08). A chosen day is kept by its start time, not its index, which means another day after midnight.
- `hook/auto-continue.js` is the hook script. It must stay plain Node.js with no dependencies.
- `test/*.test.js`: `npm test` (node:test, no dependencies) on the compiled `out/`. Each file sets
  `CLAUDE_CONFIG_DIR` to a temporary folder before requiring anything, so tests never touch the real files. Only
  modules that don't import vscode can be tested; keep logic out of `extension.ts` and `usageRefresh.ts` for that
  reason (`limitWindowKey` moved to `usageMath.ts` so its jitter test could run, and the lists, alerts and status
  texts moved out of `extension.ts` on 2026-12-07). The one exception is `activate.test.js`: it starts the whole
  extension with a stand-in `vscode` module in a temporary home folder, and fails on any error in its first seconds
  (added on 2026-12-09, after 0.4.0 failed to start because the account runtime asked the dashboard for its scanner
  before the dashboard had it). Give the stand-in whatever new API the extension starts to use. `docs.test.js`
  fails when a setting (`` `headroom.x` `` in backticks) or command (**Headroom: Title**, as the palette shows it)
  in package.json isn't in the README. Run `npm test` before packaging.
- `tools/` holds `scan-test.js` (the scanner on the real files, read-only), `real-check.js` (what every tab would
  show from the real files, read-only, with timings: use it to check a change on real data), `preview.html` with
  sample data, `notifications.html` (VS Code's notifications and status bar items, drawn with Headroom's texts),
  `screenshot.ps1`, `readme-preview.js` (the README rendered locally) and `icon.ps1` (`media/icon.png` from
  `docs/logo.svg`).

Build: `npm run compile`. Package: `npm run package` (`tools/package.js`: writes `release/headroom-<version>.vsix` and
deletes any older `.vsix` there, so the folder holds only the latest; since 2026-12-09). Install:
`code --install-extension release/headroom-<version>.vsix`.
The package step rewrites the README's relative links (the screenshots) to the GitHub repository in package.json,
so the Marketplace page shows them only once the repository is pushed. Release notes go in CHANGELOG.md. Windows
has been used by hand, and on 2026-12-10 the panel on the user's work Mac (Claude Code on Amazon Bedrock, through a
company gateway: no Claude login, so API billing); the README says so. Linux and the hook on macOS are untried. `.github/workflows/test.yml` runs `npm test` on Windows, macOS
and Linux (Node 22) for every push and pull request that changes more than docs (Markdown files other than the README,
and `docs/`, don't run it; since 2026-12-10) (163 tests on 2026-12-11). On 2026-12-09 all 105
then passed on all three, the first run on macOS and Linux, including the folder linking and the settings-link test that Windows skips without
Developer Mode. A test that can't run on one system must skip there with a reason, not fail. On Linux the workflow also
builds the `.vsix`, starts the extension from the unpacked package (`HEADROOM_EXTENSION_DIR` in `activate.test.js`),
so a file `.vscodeignore` leaves out fails the run, and keeps the package as a download on the run's page for 30
days. The README's badge shows the latest run. The hook waking a real
session on macOS or Linux is still untried. The Marketplace icon is `media/icon.png` (128 px), rendered from
`docs/logo.svg` (since 2026-12-07: a usage line rising toward a limit line, with room left under it; it was a
stopwatch). The activity bar uses `media/icon.svg`, a one-colour version.
`tools/preview.html` takes `?theme=light` for VS Code's Light Modern colours: check both themes when colours change.
It also takes `&rc=on` (or `unknown`) for the RC tab, `&change=billing,plan-price` for Settings' opened controls,
and `&early=on` for a waiting session whose weekly limit was reset early (the `limits-early` picture).

## Releasing

Only when the user asks: a release is public. The steps, as for 0.4.3 on 2026-12-09:
1. `npm test` passes, and the latest GitHub Actions run is green.
2. `npm version <x.y.z> --no-git-tag-version` (package.json and package-lock.json), and the CHANGELOG's
   "Unreleased" heading becomes `## <x.y.z>`.
3. `npm run package`, then `code --install-extension release/headroom-<x.y.z>.vsix --force`, and the user reloads
   VS Code to check that the panel loads. 0.4.0 was released without that check and didn't start; its `.vsix` was
   taken off its release (the release and its notes stay) and 0.4.1 fixed it.
4. Commit "Release <x.y.z>", tag `v<x.y.z>` (annotated), push master and the tag.
5. The tag starts `.github/workflows/publish.yml`: it checks the tag against package.json, runs the tests, builds the
   package, starts the extension from it, publishes it to the Marketplace (`vsce publish --oidc`), then creates the
   GitHub release with the same `.vsix` and that version's CHANGELOG section as notes, and last publishes it to Open VSX
   (`ovsx publish --trusted-publishing`). Watch the run. The CHANGELOG
   is public, so its sections never hold personal details.

The Marketplace side (publisher `shyam-sangeeth`, created on 2026-12-09; it must match `publisher` in package.json)
is Trusted Publishing: a policy on the publisher's page names owner `Shyam-Sangeeth`, repository `Headroom` and
workflow `publish.yml`, and the job's `id-token: write` lets GitHub sign it in. No token is stored. `vsce` has
`--oidc` from 4.x, which needs Node 22. Azure DevOps Personal Access Tokens, which `vsce login` used, can't be had
any more: Microsoft retired the global ones on 2026-12-01. If publishing fails, the user uploads the `.vsix` from
step 3 at marketplace.visualstudio.com/manage, and `gh release create v<x.y.z> release/headroom-<x.y.z>.vsix
--title "Headroom <x.y.z>" --notes-file <notes>` makes the GitHub release, as for 0.4.0 to 0.4.2. The README is the
Marketplace page too. The search keywords are `keywords` in package.json (nine since 2026-12-16, when `anthropic`,
`limits`, `cost` and `context window` were added; vsce allows at most 30); both stores take them only from a
release.

Open VSX (open-vsx.org, where Cursor, Windsurf and VSCodium get extensions; set up 2026-12-16): namespace
`shyam-sangeeth`, the same extension ID, also Trusted Publishing (Settings > Trusted Publishers names owner
`Shyam-Sangeeth`, repository `Headroom`, workflow `publish.yml`; ovsx 1.5.0, pinned in the workflow). It runs after
the GitHub release, so a failure there holds nothing up: re-run the job (the Marketplace step skips the published
version and the release step finds its release). By hand: `npx ovsx publish release/headroom-<x.y.z>.vsix` with an
Open VSX token in `OVSX_PAT`, which only the user handles; he deleted the first one on 2026-12-17, so this needs a new
one. Headroom is tested in VS Code only.
0.5.1 went up by hand on 2026-12-16 (the very first version needs a token), the GitHub release's own `.vsix`.
Only a namespace owner can add a trusted publisher, and creating the namespace made the user only a contributor: he
claimed ownership through an issue in EclipseFdn/open-vsx.org on 2026-12-16 (same name as the Marketplace
publisher). It was approved on 2026-12-17 (the namespace shows as verified), and he added the trusted publisher the
same day. The workflow's Open VSX step first ran in 0.5.2 (2026-12-17) and published it without a token.

## Bugs and issues

Bugs are GitHub issues (since 2026-12-09, when #1 to #21 were filed for the bugs found and fixed from 0.4.0 on). For
each bug found: an issue with the `bug` label saying what happened, the cause, the fix and the commit, closed as
completed with "Fixed in <version> (<commit>)", or "Fixed on master in <commit>; ships in the next release" until it's
released; when it is, a comment "Released in <version>" with the release's link. A limitation that can't be fixed in code and is documented instead is closed as not planned. A bug not fixed
yet stays open. The CHANGELOG's bullet ends with the issue number, e.g. "(#13)". Issues are public: no personal
details, paths from this PC or account names.

## Several accounts (since 2026-12-08)

Each account is a Claude Code folder (`CLAUDE_CONFIG_DIR`); the default folder is Main. Headroom only switches when
the user clicks: don't add automatic switching at a limit (declined on 2026-12-08: it would make Headroom a tool for
getting around usage limits).

- **Switching.** `switchAccount` edits only the `CLAUDE_CONFIG_DIR` entry of `claudeCode.environmentVariables` (user
  settings; the setting is machine-scoped). When the setting changes (Switch, the alert, another window, or by hand),
  `start()` disposes the `AccountRuntime` and makes one for the new folder; the Dashboard attaches to it. Facts, read
  in the Claude Code extension's `extension.js` (2.1.337) on 2026-12-08: the panel builds each session's environment
  from that setting when it starts the session (`uo()`), watches it, and re-reads the account from the new folder.
  Seen working live on 2026-12-08.
- **Runtime and storage.** An `AccountRuntime` holds what follows the active account: its UsageRefresher, file
  watches, hook refresh and its listeners on that account's scanner. Each account has its own storage
  (`storageFor`: Main keeps the global storage root, so nothing moved for existing users; others use
  `accounts/<id>`). Alert markers for accounts other than Main carry the account's id.
- **Scanners.** `Scanners` keeps one Scanner per real chat folder, kept across switches, and the scanner's root is
  resolved, so a folder shared by several accounts is read once with one set of paths. `Dashboard.others` gives the
  scanners of the other signed-in accounts that have chats of their own.
- **Shared chats** (asked for on 2026-12-09). `Dashboard.shareChats`, on each refresh, makes every added account with
  no chat files of its own link its `projects` and `file-history` folders to Main's (directory junctions;
  `shareHistory` in `accounts.ts`). No button: the user asked for it by default. The swap makes the link under a
  temporary name and moves the old empty folder aside before renaming the link in: the first version deleted the
  folder first, and when the link then failed inside VS Code the account was left with no `projects` folder (the
  exact error wasn't logged). A failure now shows on the account's card and is tried again 10 minutes later.
  Removing an account unlinks its folders first: any link to Main's, also from a share that stopped halfway
  (`linksToMain`). An account with chats of its own is never linked (that would mean moving them), and neither is a
  folder set in the panel's setting by hand (not `added`) or a chat folder that is already a link elsewhere (the
  user's own: `historyState` calls it `own`). A folder that can't be read counts as holding chats. The folder moved
  aside is checked again before the link goes in, and only its empty folders are deleted, never a file. If the active
  account's share fails, its runtime starts again, since its scanner was stopped for the swap (found in review on
  2026-12-09: the panel froze for that account).
- **Whose reply it is.** Claude Code writes a `session-owner` record (`accountUuid`, no timestamp) every few replies.
  The scanner keeps the changes as `SessionFile.owners` ([from, accountUuid], from = just after the last reply) and
  each limit stop's `owner`. `ownedBy` (in `usageMath.ts`) gives the active account only its own replies, so its
  limits, estimates, alerts and stops (`Dashboard.limitFiles`) leave out other accounts' replies in shared chats.
  Anything written before a file names an owner belongs to the account whose folder it really is (Main for Main's).
- **The split** (asked for on 2026-12-08). Limits, their estimates, the forecast, alerts and credits use only the
  active account's own replies (`usageView`'s `limitFiles`). The activity sections (tokens per day, where tokens
  went, models and cost, biggest requests, caches, the cache countdown, the limit history), the stopped sessions and
  the notifications take `Dashboard.allFiles`: every scanner's files, the ones last written by another account as
  copies with `SessionFile.account` (the name) and `accountId` set by `labelFiles` in `accounts.ts` (never cached),
  shown as "· on <name>". Finding the account again goes by `accountId`: names needn't be unique. The plan comparison adds up every
  signed-in account's plan price (`modelsView`'s `otherPlans`), also the ones sharing Main's chats. Sections that belong to one account carry its name in a pill
  (`accountPill` in `dashboard.js`), only with more than one account.
- **Opening another account's chat.** `openSession` opens a chat the active account's folder holds (shared) as it is;
  one in another account's own folder asks to switch back first, since the panel finds a chat only in its account's
  folder.
- **No switching while Claude works** (asked for on 2026-12-08, any account's chat). The scanner keeps `turnOpen`: a
  user prompt or tool result opens it, unless it's Esc's "[Request interrupted by user" or a slash command; a
  main-thread reply sets it from `stop_reason` (open unless `end_turn`, `stop_sequence`, `max_tokens` or
  `refusal`). `runningChats` counts a chat while its file changed in the last 10 minutes (`RUNNING_QUIET_MS`);
  `switchAccount` refuses with `switchBlockedText`, and the Accounts tab greys Switch.
- **Auto-continue per account.** Claude Code keeps `autoContinueAtUsageLimit` and the hook per folder, so each account
  card shows `autoContinue` (`autoContinueIn`), and the "Switched" message says when it's off. The uninstall script
  can't read VS Code settings, so `installHook` records each other account's folder in
  `<default folder>/headroom/hook-folders.json` (`hookFolders`).
- **A limit used elsewhere.** A window whose use all happened on another device has no chart (`noLocalUse`), and the
  weekly forecast needs 2 weeks of the account's chats here (`forecastFrom`): the panel says so instead of leaving a
  gap.

Facts it relies on, checked on 2026-12-07 against Claude Code 2.1.337:
- **Limit records.** A limit stop is an assistant record with `error: "rate_limit"`, `isApiErrorMessage: true`,
  `quotaLimits.resetsAt` (Unix seconds) and `quotaLimits.rateLimitType`. The types seen are `five_hour`,
  `seven_day` and `seven_day_overage_included`.
- **Who continued.** On a user record, `origin.kind` is `human` when the user typed the prompt. When Headroom's hook
  wakes a session, the wake is a user record with `origin.kind` `task-notification` (seen on 2026-12-08). Claude
  Code's own continuing hasn't been seen, so anything other than `human` counts as automatic.
- **Plans and API billing.** `~/.claude.json`'s `oauthAccount` has `organizationType` (`claude_pro`, `claude_max`,
  `claude_team`, `claude_enterprise`: the four types Claude Code's program maps to its plans, checked in 2.1.337) and
  `organizationRateLimitTier` (`default_claude_ai`, `default_claude_max_5x`, `default_claude_max_20x`). `readAccount`
  in `claudeUsage.ts` calls it a plan when the type is one of those or plan-limit figures exist, else API billing;
  `headroom.billing` overrides it. API billing hasn't been tried on a real account yet, only plans.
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
- **No token totals for limits.** Anthropic gives limits only as percentages. Converting tokens into a percentage with
  a fixed table was tried on 2026-12-07 against real usage and didn't match the reported percentage. So the dashboard
  estimates only from the window's own pace, and labels every estimate as one.
  - Reply cost is `costOf` in `scanner.ts`: the sixth figure of `Tokens`, the reply's API price in dollars at its
    own model's list price (`src/prices.ts`, prices of 3 Nov 2026 from the claude-api skill), with 5-minute and
    1-hour cache writes priced apart. A model missing from the table is priced as Opus 5.5 for the estimates and
    shown as "price unknown". Until 2026-12-07 it was input + 5 × output + 2 × writes + 0.1 × reads for every model.
  - The window's cost when the percentage was saved, divided by that percentage, gives the cost of 1%.
  - Time left comes from the cost per hour over the last hour (5-hour limit) or the last day (weekly).
  - **Weekly forecast** (`weeklyForecast`, since 2026-12-07): with 2 to 4 past weeks on disk (from the earliest
    10-minute bucket), the weekly window adds the cost of the same stretch "now to the reset" from each past week to
    what's used now. The median week sets `runsOutAt` and `lastsUntilReset` (so the alerts use it), the quietest and
    busiest make the chart's band, and the projection line is dropped. The usual-day bars are each weekday's median
    too (they were means until 2026-12-08, when one heavy week made the bars add up to about twice the typical
    week's rise). Checked on 2026-12-08 against an
    independent recomputation from the raw buckets: used %, tokens, the three forecast paths and the bars all
    matched.
  - Replies left come from the average cost of the latest conversation's last 5 main-thread replies.
- **Refreshing the figures.** `claude -p /usage --no-session-persistence` (Claude Code's own program, from the Claude
  Code extension's `resources/native-binary`) is a local command (`supportsNonInteractive`). It fetches the usage
  figures, updates `cachedUsageUtilization` in `~/.claude.json`, prints them, and exits in about 3.5 s, without a
  model request. Tested on 2026-12-07. Run it without a shell: Git Bash rewrites `/usage` into a path, and Claude then
  gets it as a prompt. Claude Code makes a `~/.claude/projects/<folder>/memory` folder for each new folder it starts
  in, so `src/usageRefresh.ts` runs it from the home folder.
- **/usage output** (2.1.337): stdout has "What's contributing to your usage?" with periods headed
  `Last 24h · <n> requests · <n> sessions` and lines `  <n>%  <tip> · run /clear`, plus notes such as
  `Top skills: /<skill> <n>%`. stderr has `Warning: this sign-in ends between <date> and <date> (...)`.
  `src/usageReport.ts` parses both and saves them to the extension's global storage (`usage-report.json`), which
  every window watches. The refresher also runs when that report is over an hour old, and, while the report holds
  a sign-in warning, when `~/.claude.json` changed since it (`signInRecheck`; at most every 5 minutes): on 2026-12-08
  the banner stayed after `/login` because the last report was from before it. Signing in again does clear the
  warning.
  The schedule is one function, `usageRunDue` (with `usageRunGap` and `nextUsageRuns`) in `usageReport.ts`:
  `UsageRefresher.maybeRun` decides from it, and `nextRuns` gives the panel the times for the "↻ 4:08" timer beside
  "Updated at" on Plan limits, Usage credits and Tips (since 2026-12-08). Change the schedule there, never in one place
  alone, or the timer and the real runs drift apart.
- **A limit is reached before the figures say so.** The cached percentage can lag a limit stop by minutes
  (on 2026-12-07 the bars still showed the old figure after a stop). So `activeStops` in `usageMath.ts` takes the
  latest `five_hour` and `seven_day*` stop whose reset is ahead and whose session hasn't gone on, and `windowView`
  shows that window as 100% used with `reachedAt`, and runs `/usage` at once (`UsageRefresher.runNow`).
- **A free limit reset** (seen once, on 2026-12-10; Anthropic offers it one time). The weekly limit stopped a
  session at 19:25:14 IST (`seven_day`, resets 12 Dec 23:30). The user took the reset in Claude Code a minute later.
  The saved figures (`cachedUsageUtilization`, recorded every minute by a read-only watcher) went from `seven_day`
  100% to 0.7% at the next `/usage` (19:30:24) with **the same `resets_at`**; `limits[]`'s `weekly_all` went from
  `is_active: true`, `severity: critical` to `false`, `normal`. The 5-hour window moved too (7.9% resetting 18:40 UTC,
  then 6.4% resetting 18:50 UTC). No other field says a reset happened. So an early reset shows only as figures,
  fetched after a stop, below 100% for that window before its `resets_at`. Handled since 2026-12-11: `liftedAt` in
  `usageMath.ts` (figures fetched after `hitAt` and before `resetsAt`, the stop's window under `LIFT_BELOW_PERCENT`,
  90, so 99.6% isn't a reset; per-model weekly stops aren't judged). `Lifted` goes into `activeStops` (the bar shows
  the real figure), `pausedLimits`/`findLimit`/`toView` (the view's `resetsAt` becomes the lift, with `liftedAt` and
  `plannedResetAt`, so the countdown, status bar and reminder treat it as reset), `autoContinued` and the texts
  ("reset early"). `Dashboard.lifted` judges each stop on its own account's figures (owner, else the file's account,
  else the active one; `AccountView.usage`, so the files aren't read twice), at most once a second, through
  `rememberLifts`: the first sighting per stop id is kept in `globalState` (`liftedStops`, pruned after 8 days),
  because each fetch gives a later time and use can climb back over 90% before the planned reset (both found in review
  on 2026-12-11; the card's time crept on, and the stop came back in force). `limitsView`/`usageView` and the alerts
  take that `Lifted`; each lifted() reads `liftedStops` afresh and a new sighting is merged with what other windows
  saved (earliest wins), so windows don't overwrite each other. Reminder timers are moved when a stop's due time
  changes (`timerDue`), or a lift's reminder came at the planned reset. A window reset early keeps its `resets_at`, so
  `windowLifts` gives `windowView` the lift (`WindowView.liftedFrom`): the use, the chart and the estimates count from
  it (else the old week's use made the time left about 10x too long), and the alert keys add it (alerts claimed before
  the reset come again). `limitHistory` doesn't merge a stop after a lift into the one before (same reset time). The
  hook stops watching once the session went on (each retry that hits the limit starts its own run), and wakes early
  once per limit window (`claimEarly`, by reset time) so a misread can't wake it again and again; after that it waits
  for the real reset only if that's within 8 hours of the run's start (Claude Code kills a hook after 30,000 s). A
  reopened session's 30-minute rule also applies to a lift the watch finds later when the figures at the start were
  stale (see the fourth review below). From the third review (2026-12-11): `windowLifts` takes the latest lift among the window's stops (a later
  stop that wasn't lifted doesn't undo it), a stop whose owner isn't among the accounts falls back to the file's
  account, lifts are kept as long as the history shows them (`historyDays`), the history row says "Reset early", and
  the status bar's tooltip says when a session can go on beside another's countdown. Left as is: a hook whose Claude
  process can't be found can use up the one early wake (as `claimWake` already could), and the "continued" notice
  can be missed when VS Code was closed during the lift and the figures climbed back over 90% before it opened.
  From the fourth and fifth reviews (2026-12-11): `liftedAt` counts, for a stop that went on, only figures fetched
  before its `continuedAt` (today's figures said nothing about when, gave the history and `windowLifts` late times,
  and made a session that went on with extra usage look reset early; a cap at `continuedAt` was tried and did that),
  so `toView` asks for every stop, the history keeps "Reset early" after the session goes on, and `autoContinued`
  asks `lifted` as it is. `windowLifts` gives the lifted stop's `hitAt`, not the lift's time: that's when figures
  first showed it, hours late when VS Code was closed (the chart then said "used elsewhere" and the pace was too
  high), and the limit held from the stop to the reset. A stop with no owner, or one not among the accounts, goes by
  the file's `accountId`, else `fallbackOwner` of the active folder (Main for Main's, not the active account after a
  switch); an unknown owner only when that account's `accountUuid` isn't known, else it isn't judged. A dismissed stop
  doesn't keep the faster fetching (`stopInForce`). The 30-second tick runs
  `scheduleReminders` too, so a lift seen without a chat file changing moves its reminder. The hook's reopened rule
  for a lift found during the watch goes by `max(hitAt, the figures' fetch time at the start)` against the run's
  start: a lift that comes while the session is open wakes it (it had gone back to never waking it). Left as is:
  `limitsView` without a `Lifted` (tools only) judges with no memory, so its alert keys change with each fetch. While a stop is in force, `UsageRunInput.stopped` makes the
  figures due at the set minutes even without use (`stopInForce`). The hook (`liftedAt` in `auto-continue.js`, the
  same rule on `<config dir>/.claude.json`, written out since the hook can't import `configFileOf`) checks every
  minute, wakes at once on a lift, and for a reset over 8 hours away watches only for a lift, up to 8 hours, and not
  at all when Claude Code's process can't be found (it couldn't tell when it closes). A reopened session with a lift
  is judged from its stop (the lift's own time isn't known): over 30 minutes ago, it's left to the user. The faster
  fetching is for the active account only. Checked against the recording: lifted at 19:30:24, and not on the
  figures at 19:17, 19:23 or 19:25:16 (100%).
- **Cache lifetime.** A reply's `usage.cache_creation` splits cache writes into `ephemeral_1h_input_tokens` and
  `ephemeral_5m_input_tokens`. Claude Code's sessions write the 1-hour cache (seen in the panel). A conversation's
  cache expires that long after its last request (`cacheStates` in `usageMath.ts`), and its context is the last
  request's input + cache writes + cache reads.
- **The context window** (checked in Claude Code 2.1.340 on 2026-12-10): `/context` divides by the auto-compact
  window when one is set, not the model's maximum. Set by `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (env; `/autocompact` then
  says "from CLAUDE_CODE_AUTO_COMPACT_WINDOW"), or `autoCompactWindow` in settings.json, per model under
  `modelSettings.<model>` (matches dated and `[1m]` spellings) or top-level; sizes like `500k` or `200000`, at least
  100000, or `auto`. `src/contextWindow.ts` (`windowFor`) takes the env var from settings.json's `env`, the panel's
  `claudeCode.environmentVariables`, then VS Code's environment (`claudeEnvs`), and caps it at the model's window; a
  value it can't read leaves the settings in charge, and "auto" (env or per model) means the model's window.
  `windowsByAccount` gives each conversation its own account's settings. Unknown: the size
  "auto" picks (Claude Code calls it "tuned for your model", maybe served per account and cached in `~/.claude.json`'s
  `autoCompactWindowsCache`, which is null on this PC because the user set `autoCompactWindow` 1000000); Headroom
  uses the model's window for it. Found on the user's work Mac (Claude Code on Amazon Bedrock through a company
  gateway, Sonnet 5.5, the variable at 500000 in settings.json's `env`): Headroom said 6%, `/context` 12%. Headroom
  takes the variable before `modelSettings`; whether Claude Code does too for a model with its own setting is
  unchecked. `modelKey` in `prices.ts` also reads Bedrock (`us.anthropic.…`, `-v1:0`) and Vertex (`@date`) ids and
  `[1m]` since then; which spelling Bedrock sessions write into the session files is still unseen.
- **Prices setting** (since 2026-12-10, `headroom.prices`): `setPrices` in `prices.ts` lays it over `BUILT_IN` (and
  `BUILT_IN_LONG`, Haiku 5.5's long-prompt price) by `modelKey`; an entry missing a figure is skipped. package.json's
  default must equal `builtInPriceSetting()` (`pricesSetting.test.js` checks): update both when prices change. Each
  reply's dollars are worked out when its file is read, so the scan cache keeps `priceKey()` and is read again when
  it differs; a change of the setting calls `Scanners.rescanAll`. `setPrices` runs in `activate` before any scanner.
  The Settings tab's editor (`pricesEditor` in `dashboard.js`, one model at a time, starting at the most used) posts
  `setPrice`/`resetPrice`; `withPrice`/`withoutPrice` keep only models that differ from `BUILT_IN` (and entries
  they can't read, as written), so a later built-in price change still reaches the others. They write to the scope
  that holds the setting (`settingScope`: folder, workspace, else user; the Usage sections too); Reset all clears
  every scope (`clearSetting`). The chosen model is kept in `vscode.setState` (`priceModel`). Typed numbers go through `typedNumber` (a decimal comma is a
  decimal point; "-3" or "2.5.1" put the old value back), the plan price too.
- **Cloud providers** (since 2026-12-10, `src/provider.ts`): `CLAUDE_CODE_USE_BEDROCK`, `_VERTEX` or `_FOUNDRY` (names
  from Claude Code 2.1.340), read like the context window's variable (`claudeEnvs` in `provider.ts`: the account's
  settings.json `env`, the panel's variables, VS Code's environment; only "1", "true", "yes" and "on" count as on,
  as in Claude Code's isEnvTruthy). Such an account is API billing (`billing()`,
  `AccountView.provider`), its card names the provider with no sign-in prompts, `UsageRefresher` gets `off` (no
  `/usage` runs: no login, no figures, no tips), the Tips tab and Settings say so. `tools/preview.html?provider=bedrock`
  draws it. Found on the user's work Mac on Bedrock.
- **Remote Control** (checked on 2026-12-10 against Claude Code 2.1.341, by Sain for #23). A chat's file holds
  `bridge-session` records (`bridgeSessionId`, `lastSequenceNum`): the link's id while it's on, and an empty id when
  the chat closes or it's turned off. The scanner keeps the latest as `SessionFile.remote`. A killed process never
  writes the empty one, so a link counts as on only while `~/.claude.json`'s `replBridgePlaceholders` lists it with a
  `pid` that's running (`remoteControlLinks` in `claudeUsage.ts`; on that day its two entries were exactly the two
  chats with it on, both pids live `claude` processes). Each entry also has `procStart` (the process's start as a
  Windows FILETIME on Windows, exactly `Get-Process`'s `StartTime.ToFileTimeUtc()`, checked on 2026-12-11), `createdAt`
  and `usedAt` (ms). After a crash the pid can belong to another program, and `process.kill(pid, 0)` says EPERM, which
  counts as running. So on Windows `processStarts` (`src/processStart.ts`, one PowerShell run, about 0.2 s) checks the
  pid's process started at `procStart`: `Dashboard.sameProcess` caches the answer by `pid:procStart` for 5 minutes and
  refreshes when it comes in. Until then, and on macOS and Linux, a link created before the last boot is skipped
  (the uptime isn't enough on Windows alone: Fast Startup keeps it across a shutdown). If several chats name one live
  link, only the most recent shows it. A `~/.claude.json` that can't be parsed (Claude Code writing it) makes
  `remoteControlLinks` throw, and `liveLinks` keeps that file's last answer: an empty set would put "+ Remote" on
  chats that have it on. A killed process changes no file, so while the tab is on and showing, the 30-second status
  tick works the links out again (`recheckLinks`) and refreshes when they changed. Entries with no `pid` at all, or a field that isn't an object, mean the form changed:
  `remoteControlLinks` gives null and the tab says it can't tell, with no buttons. Headroom can't turn Remote Control
  on: the panel sends its Claude process a `remote_control` control request. The panel's `/remote-control` (alias
  `/rc`) toggles it, so "+ Remote" opens the chat with `/remote-control` typed in (`REMOTE_CONTROL` in
  `extension.ts`) and the user presses Enter. Offer it only on chats that are off: on an open chat it would turn it
  off. Clicking it in a real VS Code hasn't been tried yet. Who can use it (Claude Code's docs, read on 2026-12-11):
  Pro, Max, Ultra, Team and Enterprise signed in through claude.ai; not API keys, Bedrock, Google Cloud, Foundry, a
  non-Anthropic `ANTHROPIC_BASE_URL`, or with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`/`_DISABLE_FEATURE_FLAGS` set;
  on Team and Enterprise an Owner turns it on in admin settings (off by default). So with API billing
  `state().remoteControl` is null and the Beta switch is greyed with the reason (`settings.remoteControlTab` keeps
  the setting's own value; `remoteControlAvailable` in `usageView.ts`), and on Team or Enterprise the tab says an
  Owner must turn it on (`teamPlan`). The environment variables and the org toggle aren't checked. The process checks
  run as one PowerShell call for every link that needs one (`checkProcesses`, one at a time), and a failed call caches
  nothing: `processStarts` gives null then, not an empty map, which would have shown live links as off.
- **Marker text inside other records** (found in review on 2026-12-10, #34). The scanner finds `session-owner`,
  `bridge-session` and `compact_boundary` records by their text before parsing, but that text can sit unescaped in a
  tool call's input object. Until `CACHE_VERSION` 16 such a reply was skipped (its tokens, cost and model lost);
  now a line is only taken as one of those records when its parsed type says so.
- **Compaction.** /compact (or an automatic compaction) writes a `system` record with `subtype: "compact_boundary"`
  and `compactMetadata` (`preTokens`, `postTokens`), and no reply until the next message (seen on 2026-12-09). The
  scanner sets the context to `postTokens` there, or the Cache tab showed the old size until the next reply.
- **The setting.** `autoContinueAtUsageLimit` is a documented Claude Code setting, offered in the terminal's
  `/config` but not in the VS Code panel's. It does nothing in the panel: on 2026-12-07 a panel session hit its
  5-hour limit with the setting on, and nothing happened at the reset (no records until the user typed).
- **The auto-continue hook** (a `StopFailure` hook with matcher `rate_limit`, `asyncRewake: true`, timeout 30000 s).
  A test hook proved on 2026-12-07 that an `asyncRewake` hook exiting with code 2 wakes an idle VS Code panel session
  (its stderr reaches the model as a stop-hook message), and that such a hook may run past the 10-minute default when
  its `timeout` says so (one slept 660 s with timeout 900 and still woke the session). StopFailure's input has
  `error` and `transcript_path`, but no reset time, so the script reads `quotaLimits.resetsAt` from the session file.
- **A hook wakes only through the process that started it** (found on 2026-12-08). A limit stopped a panel session;
  VS Code restarted while the hook waited, and the panel resumed the session in a new Claude process. The old hook
  went on running as an orphan, logged "waking Claude" at the reset and exited 2, and nothing happened: no record in
  the session. So the script also runs as a `SessionStart` hook (matcher `resume`; Claude Code fires it with
  `source: "resume"` when the panel reopens a session, checked in the 2.1.337 program), takes the wait over when the
  last limit is unanswered and reset under 30 minutes ago, and every run watches the Claude process that started it
  (on Windows the parent of its PowerShell, found through `Get-CimInstance`; elsewhere its parent) and stops when
  it closes. A marker in `headroom/woken` makes sure only one run wakes a limit. Tested on 2026-12-08 through
  stream-json mode (`claude -p --resume <id> --input-format stream-json --output-format stream-json --verbose
  --settings <test file>`, as the panel runs Claude Code, on a throwaway Haiku session): a SessionStart(resume)
  `asyncRewake` hook that slept 15 s and exited 2 woke the session, and a message sent while it slept got its reply
  at once, so the hook doesn't hold the session up.
- **What runs the hook script** (checked 2026-12-07):
  - Claude Code's program can't run scripts: `BUN_BE_BUN=1 claude.exe script.js` sent the path to the model as a
    prompt. Don't try that again.
  - Hooks get no Node.js and no `ELECTRON_RUN_AS_NODE` from the panel. `Code.exe` with `ELECTRON_RUN_AS_NODE=1`
    runs scripts (Node 24 in VS Code 1.149), passing stdin, stderr and the exit code on.
  - A hook entry has no `env` field. Exec form (`command` + `args`) spawns without a shell. Without `args`, the
    command runs in Git Bash, or PowerShell on Windows without Git Bash. A `.cmd` as an exec-form command doesn't run.
  - So on Windows the entry runs `powershell.exe -NoProfile -NonInteractive -Command "$env:ELECTRON_RUN_AS_NODE='1';
    & '<Code.exe>' '<script>' | Out-Host; exit $LASTEXITCODE"`. Without `| Out-Host` PowerShell doesn't wait for
    Code.exe (a windowed program) and returns 0. On macOS and Linux it runs `/usr/bin/env ELECTRON_RUN_AS_NODE=1
    <program> <script>`, untested so far.
  - Hooks fire during `claude -p /usage --no-session-persistence --settings <file>` (SessionEnd does), which uses no
    tokens, so a hook entry can be tried there without touching the real settings.

Rules:
- **The session files are the user's real data.** Read them, never write them. The same goes for `~/.claude.json`,
  which the dashboard only reads. The one change Headroom makes in an account's folder is linking its empty chat
  folders to Main's (see "Shared chats"); never move or delete a chat.
- **Never read or use the user's Claude login** (`~/.claude/.credentials.json`).
- **The settings file is also real.** Test changes to `~/.claude/settings.json` on a copy, through
  `CLAUDE_CONFIG_DIR`.
- **Don't send a message to a real session to test.** A test that continues a session uses the user's quota and
  changes their work.
- Commit and push only when asked.
