// The VS Code side: the webview view, the status bar items, the dialogs, reminders and alerts, and the wiring
// between them. What they show is worked out in modules that don't import vscode (limitList, usageView, accounts), so
// the tests can run it; keep it there.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { LimitEvent, Scanner, SessionFile } from './scanner';
import { readAutoContinue, readSettings, settingsPath, watchSettings, writeAutoContinue } from './claudeSettings';
import { windowsByAccount } from './contextWindow';
import { builtInPriceSetting, modelName, PRICES_AS_OF, priceTable, setPrices, withoutPrice, withPrice } from './prices';
import { claudeEnvs, providerOf } from './provider';
import { hookedFolders, hookLogPath, hookScriptPath, hookStatus, installHook, refreshHook, removeHook, restoreHooks } from './autoContinueHook';
import { Billing, LimitWindow, readAccount, readUsage, remoteControlLinks, watchUsage } from './claudeUsage';
import { claudeExecutable, UsageRefresher } from './usageRefresh';
import { readUsageReport, reportPath } from './usageReport';
import { activeStops, cacheStates, chatList, DAY, Lifted, liftedAt, ownedBy, rememberLifts } from './usageMath';
import { processStarts } from './processStart';
import { PAUSED_WINDOW_MS, autoContinued, continuedDueAt, continuedText, RunningChat, runningChats, switchBlockedText, findLimit, limitHistory, pausedLimits, pausedStatus, REMIND_LATE_MS, reminderDueAt, reminderDueNow, reminderText, samePath, ViewLimit } from './limitList';
import { alertNotice, cacheWarning, collapsedSections, lastReplyAt, limitAlerts, limitsView, planPricesOf, remoteControlAvailable, usageSections, usageView } from './usageView';
import { OnceMarkers } from './onceMarkers';
import { copyOldStorage, forgetHookRestore, hookRestoreDue, noteHookedFolders, OLD_EXTENSION_ID, oldCopyOnDisk } from './oldCopy';
import { configFileOf, defaultClaudeHome, setActiveConfigDir } from './claudeDir';
import { accountEntries, AccountEntry, accountId, activeConfigDir, AccountView, fallbackOwner, folderKey, labelFiles, listAccounts, newAccountFolder, shareHistory, unshareHistory, withConfigDir } from './accounts';

// Alert and reminder markers older than this are deleted at startup: their limit windows are long over.
const MARKER_MAX_AGE_MS = 30 * DAY;
const CLAUDE_OPEN = 'claude-vscode.editor.open';
// The Claude Code panel's own command (alias /rc) that toggles Remote Control for the chat (checked in the 2.1.341
// webview on 2026-12-10). Headroom can't turn it on itself: the panel asks its Claude process to, over a channel only
// the panel has. So the RC tab opens the chat with this typed in, and the user presses Enter.
const REMOTE_CONTROL = '/remote-control';
// globalState: the keys of the Usage sections collapsed to a summary line.
const COLLAPSED_KEY = 'collapsedSections';
// When each stop (by its id) was first seen reset early: kept, so the time doesn't move on with each fetch and the stop
// stays lifted if use climbs back over 90% (rememberLifts). Entries go after 8 days, when no stop is in the Limits tab
// any more (PAUSED_WINDOW_MS).
const LIFTED_KEY = 'liftedStops';

function config() {
    return vscode.workspace.getConfiguration('headroom');
}

// The plan price setting as a number: a hand-edited settings.json can hold "17" as text.
function planPrice(): number {
    const v = Number(config().get<number>('planPrice', 0));
    return Number.isFinite(v) && v > 0 ? v : 0;
}

// A Claude plan or API billing: the headroom.billing setting, else API billing through a cloud provider, else what
// the active account's ~/.claude.json says.
function billing(): Billing {
    const s = config().get<string>('billing', 'auto');
    return s === 'plan' || s === 'api' ? s : activeProvider() ? 'api' : readAccount().billing;
}

// An account's settings.json (`dir`: its folder; the active one by default), {} when missing or not plain JSON.
function claudeSettings(dir?: string): Record<string, any> {
    try {
        return readSettings(dir);
    } catch {
        return {};
    }
}

// Where a headroom setting is set, the narrowest scope first: that's the value in force, so the panel changes it there
// (a change in the user's settings would do nothing while a workspace sets it).
function settingScope(key: string): { value: unknown; target: vscode.ConfigurationTarget } {
    const i = config().inspect(key);
    if (i?.workspaceFolderValue !== undefined) return { value: i.workspaceFolderValue, target: vscode.ConfigurationTarget.WorkspaceFolder };
    if (i?.workspaceValue !== undefined) return { value: i.workspaceValue, target: vscode.ConfigurationTarget.Workspace };
    return { value: i?.globalValue, target: vscode.ConfigurationTarget.Global };
}

// Removes a headroom setting from every scope that sets it, so its default is in force again.
async function clearSetting(key: string): Promise<void> {
    const i = config().inspect(key);
    if (i?.workspaceFolderValue !== undefined) await config().update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    if (i?.workspaceValue !== undefined) await config().update(key, undefined, vscode.ConfigurationTarget.Workspace);
    if (i?.globalValue !== undefined) await config().update(key, undefined, vscode.ConfigurationTarget.Global);
}

function panelEnvSetting(): unknown {
    return vscode.workspace.getConfiguration('claudeCode').get<unknown>('environmentVariables');
}

// Amazon Bedrock, Google Vertex AI or Microsoft Foundry when the account runs Claude Code through one (provider.ts).
function providerIn(dir?: string): string | null {
    return providerOf(claudeEnvs(claudeSettings(dir), panelEnvSetting(), process.env));
}

function activeProvider(): string | null {
    return providerIn();
}

// Each conversation's context window as Claude Code measures it (/context), by its own account's settings
// (contextWindow.ts: windowsByAccount).
function contextWindows(list: AccountView[] = accounts()): (model: string | null, file: SessionFile) => number | null {
    return windowsByAccount(list, (folder) => claudeSettings(folder), panelEnvSetting(), process.env);
}

function historyDays(): number {
    return Math.max(1, Number(config().get<number>('historyDays', 7)) || 7);
}

// The "almost at the limit" alert's percentage (headroom.alertPercent): 50 to 100, 90 by default.
function alertPercent(): number {
    const v = Number(config().get<number>('alertPercent', 90));
    return Number.isFinite(v) ? Math.min(100, Math.max(50, Math.round(v))) : 90;
}

function inThisWindow(cwd: string | null): boolean {
    if (!cwd) return false;
    return (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme === 'file' && samePath(f.uri.fsPath, cwd));
}

// ---- Accounts ----
// Starts the active account's runtime again (set in activate): after its chat folders are linked or unlinked, its
// scanner reads another folder.
let restartRuntime: () => void = () => {};

// The chats Claude is working in, on any account; set by the Dashboard. Switching waits until they're done.
let runningNow: () => RunningChat[] = () => [];

// The Claude Code panel's account is the folder its claudeCode.environmentVariables setting names (CLAUDE_CONFIG_DIR),
// which it reads each time it starts a session. Headroom follows the same folder, and switching is changing that one
// variable. See accounts.ts.

function panelEnv(): unknown {
    return vscode.workspace.getConfiguration('claudeCode').get('environmentVariables', []);
}

function currentAccountDir(): string | null {
    return activeConfigDir(panelEnv());
}

// The list reads every account's config and settings files, and one panel update asks for it several times: kept for
// a second, and dropped when the settings change.
let accountsMemo: { at: number; list: AccountView[] } | undefined;
function accounts(): AccountView[] {
    const now = Date.now();
    if (accountsMemo && now - accountsMemo.at < 1000) return accountsMemo.list;
    const list = listAccounts(config().get('accounts', []), currentAccountDir(), config().get<string>('mainAccountName', 'Main') || 'Main', providerIn);
    accountsMemo = { at: now, list };
    return list;
}

// Each account's own report, lock and scan cache. The Main account keeps the folder Headroom always used.
function storageFor(ctx: vscode.ExtensionContext, id: string): string {
    return id === 'main' ? ctx.globalStorageUri.fsPath : path.join(ctx.globalStorageUri.fsPath, 'accounts', id);
}

// The account's usage in a few words, for pickers and messages: "5-hour 12%, weekly 30%".
function usageWords(a: AccountView): string {
    if (a.provider) return a.provider;
    if (!a.signedIn) return 'not signed in yet';
    if (!a.usage) return a.billing === 'api' ? 'API billing' : 'no usage figures yet';
    const now = Date.now();
    // A window whose reset has passed since the figures were saved is back at 0%.
    const pct = (w: LimitWindow | null) => (w ? `${w.resetsAt !== null && w.resetsAt <= now ? 0 : w.percent}%` : '–');
    return `5-hour ${pct(a.usage.fiveHour)}, weekly ${pct(a.usage.weekly)}`;
}

function webviewHtml(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = [...Array(24)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dashboard.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dashboard.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
}

// One scanner per account, each reading its own folder's session files with its own cache, kept while the account is
// listed: the active account's feeds every tab, and the others' feed only their stopped sessions (the reminders, the
// "continued" notice and the countdown), so a chat left open on an account the panel no longer uses isn't forgotten.
// Kept across switches, so switching back doesn't read the files again.
class Scanners {
    // By the real chat folder: accounts that share Main's chats (a linked projects folder) share one scanner, so a chat
    // is read, and counted, once.
    private readonly map = new Map<string, Scanner>();

    constructor(private readonly ctx: vscode.ExtensionContext) {}

    // The real folder an account's chats are in.
    static keyOf(home: string): string {
        return folderKey(home);
    }

    // `id`: the account asking, whose storage keeps the scan cache (Main's when the folder is Main's).
    get(id: string, home: string): Scanner {
        const key = Scanners.keyOf(home);
        let s = this.map.get(key);
        if (s) return s;
        const owner = key === Scanners.keyOf(defaultClaudeHome()) ? 'main' : id;
        // The scan cache lives in a file of its own: in globalState, VS Code would load its 0.5 MB into every window.
        const cacheFile = path.join(storageFor(this.ctx, owner), 'scan-cache.json');
        s = new Scanner(
            () => {
                try {
                    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
                } catch {
                    return undefined;
                }
            },
            (data) => {
                try {
                    if (data === undefined) {
                        fs.rmSync(cacheFile, { force: true });
                        return;
                    }
                    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
                    const tmp = `${cacheFile}.${process.pid}.tmp`;
                    fs.writeFileSync(tmp, JSON.stringify(data));
                    fs.renameSync(tmp, cacheFile);
                } catch {
                    // The cache only speeds up the next start.
                }
            },
            home,
        );
        this.map.set(key, s);
        s.start();
        return s;
    }

    // Reads every chat folder again: after headroom.prices changed, since each reply's cost is worked out on reading.
    rescanAll(): void {
        for (const s of this.map.values()) s.rescan();
    }

    // Stops the scanner reading an account's own chat folder, before that folder becomes a link.
    release(home: string): void {
        const key = Scanners.keyOf(home);
        this.map.get(key)?.dispose();
        this.map.delete(key);
    }

    // Stops the scanners no listed account's chats are in (an account removed, or now sharing Main's).
    keep(homes: string[]): void {
        const keys = new Set(homes.map((h) => Scanners.keyOf(h)));
        for (const [key, s] of this.map) {
            if (keys.has(key)) continue;
            s.dispose();
            this.map.delete(key);
        }
    }

    dispose(): void {
        this.keep([]);
    }
}

// What follows the active account: its background /usage run, the watches on its files, and the hook refresh. Its
// scanner comes from Scanners. Started for the active account, and started again for the new one when the panel's
// account changes.
class AccountRuntime {
    readonly id: string;
    readonly storageDir: string;
    readonly scanner: Scanner;
    readonly refresher: UsageRefresher;
    private readonly disposables: { dispose(): void }[] = [];

    constructor(ctx: vscode.ExtensionContext, dashboard: Dashboard, scanners: Scanners, readonly configDir: string | null) {
        this.id = accountId(configDir);
        this.storageDir = storageFor(ctx, this.id);
        this.scanner = scanners.get(this.id, configDir ?? defaultClaudeHome());
        const scanner = this.scanner;
        // Every minute: if the plan-limit figures are too old, have Claude Code fetch them again.
        // Through a cloud provider there's no /usage to run (no login, no figures, no tips): it stays off.
        this.refresher = new UsageRefresher(this.storageDir, () => dashboard.post(), () => billing() === 'api', configDir, () => activeProvider() !== null);
        const refresher = this.refresher;
        // The active account's own replies, as the timer beside "Updated at" counts them (nextRuns in state()).
        // While a stop is in force, the figures are fetched at the set minutes even without use, to see an early reset.
        const checkUsage = () => {
            const files = dashboard.limitFiles(undefined, scanner);
            refresher.maybeRun(readUsage()?.fetchedAt ?? null, lastReplyAt(files), dashboard.stopInForce(files));
        };

        // A new limit stop: fetch the figures now rather than at the next scheduled check.
        let lastStopAt = 0;
        const onChanged = () => {
            dashboard.refresh();
            // Only the active account's own stops: another account's in a shared chat isn't this one's limit.
            const s = activeStops(dashboard.limitFiles(undefined, scanner), Date.now(), dashboard.lifted());
            const hit = Math.max(s.fiveHour?.hitAt ?? 0, s.weekly?.hitAt ?? 0);
            if (hit > lastStopAt) {
                const first = lastStopAt === 0;
                lastStopAt = hit;
                if (!first || hit > (readUsage()?.fetchedAt ?? 0)) refresher.runNow();
            }
        };
        // Through the same 300 ms wait as changes: every line Claude Code writes starts and ends a read, and building
        // the view for each would rebuild it three times per line.
        const onProgress = () => dashboard.refresh();
        const onSwept = () => {
            dashboard.post();
            checkUsage();
        };
        scanner.on('changed', onChanged).on('progress', onProgress).on('swept', onSwept);

        // A newer Headroom may bring a newer hook script, and a moved editor needs the hook pointed at its program again.
        const hookTimer = setTimeout(() => {
            try {
                refreshHook(ctx.asAbsolutePath('hook/auto-continue.js'));
            } catch {
                // The settings file isn't plain JSON, or the folder can't be written: the Limits tab shows the state.
            }
            dashboard.post();
        }, 3000);

        this.disposables.push(
            watchSettings(() => dashboard.post()),
            watchUsage(() => dashboard.refresh()),
            // Another window's /usage run writes a new report.
            (() => {
                const file = reportPath(this.storageDir);
                const listener = () => dashboard.refresh();
                fs.watchFile(file, { interval: 5000 }, listener);
                return { dispose: () => fs.unwatchFile(file, listener) };
            })(),
            { dispose: () => clearTimeout(hookTimer) },
            // The scanner stays (Scanners keeps it for the account's stopped sessions); only this runtime's listeners go.
            { dispose: () => scanner.off('changed', onChanged).off('progress', onProgress).off('swept', onSwept) },
            refresher,
        );
        checkUsage();
    }

    dispose(): void {
        for (const d of this.disposables.splice(0)) {
            try {
                d.dispose();
            } catch {
                // Keep stopping the rest.
            }
        }
    }
}

class Dashboard {
    private runtime!: AccountRuntime;
    private view: vscode.WebviewView | undefined;
    private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    private readonly cacheStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    private readonly timers = new Map<string, NodeJS.Timeout>();
    // When each timer's reminder is due: a stop reset early is due sooner, and its timer must move.
    private readonly timerDue = new Map<string, number>();
    private refreshTimer: NodeJS.Timeout | undefined;
    // The tab to open once the webview's script is running, and whether it is running now (a hidden view's page is
    // unloaded, and loads again when shown).
    private pendingTab: string | undefined;
    private webviewReady = false;
    // Reminders and alerts already shown, by any window.
    private readonly shown: OnceMarkers;
    // /usage runs for accounts that aren't active (the Accounts tab's "Check now"), and the watches on their files.
    private readonly otherRefreshers = new Map<string, UsageRefresher>();
    private readonly accountWatches = new Map<string, () => void>();
    // Every account's scanner; the inactive ones' stopped sessions still get reminders and the countdown.
    readonly scanners: Scanners;
    private readonly listened = new WeakSet<Scanner>();

    constructor(private readonly ctx: vscode.ExtensionContext) {
        this.scanners = new Scanners(ctx);
        // Any account's: a busy chat on another account blocks a switch too (asked for on 2026-12-08).
        runningNow = () => (this.runtime ? runningChats(this.allFiles(), Date.now()) : []);
        this.shown = new OnceMarkers(vscode.Uri.joinPath(ctx.globalStorageUri, 'reminded').fsPath);
        this.shown.prune(MARKER_MAX_AGE_MS);
        this.status.command = { command: 'headroom.show', title: 'Show Headroom', arguments: ['limits'] };
        this.cacheStatus.command = { command: 'headroom.show', title: 'Show Headroom', arguments: ['cache'] };
        ctx.subscriptions.push(this.status, this.cacheStatus);
        const tick = setInterval(() => {
            this.updateStatus();
            // A limit can be reset early with no chat file changing (another account's Check now, a fetch the
            // refresh missed): its reminder moves to the new time.
            this.scheduleReminders();
            this.recheckLinks();
        }, 30_000);
        ctx.subscriptions.push({ dispose: () => clearInterval(tick) }, { dispose: () => this.dispose() });
    }

    private get scanner(): Scanner {
        return this.runtime.scanner;
    }

    get refresher(): UsageRefresher {
        return this.runtime.refresher;
    }

    // A new account's runtime: everything shown follows it from now on.
    attach(runtime: AccountRuntime): void {
        this.runtime = runtime;
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        this.refresh();
    }

    private dispose(): void {
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        if (this.refreshTimer) clearTimeout(this.refreshTimer);
        for (const r of this.otherRefreshers.values()) r.dispose();
        for (const stop of this.accountWatches.values()) stop();
        this.scanners.dispose();
    }

    // The scanners of the signed-in accounts the panel doesn't use now, besides the active one's: one per real chat
    // folder, so an account sharing Main's chats adds none. Stops the scanners no listed account needs.
    private others(list = accounts()): { account: AccountView; scanner: Scanner }[] {
        // An account through a cloud provider has no Claude login but chats of its own all the same.
        this.scanners.keep(list.filter((a) => a.active || a.signedIn || a.provider).map((a) => a.folder));
        const out: { account: AccountView; scanner: Scanner }[] = [];
        for (const a of list) {
            if (a.active || !(a.signedIn || a.provider)) continue;
            const scanner = this.scanners.get(a.id, a.folder);
            if (scanner === this.scanner || out.some((o) => o.scanner === scanner)) continue;
            if (!this.listened.has(scanner)) {
                // Its first read ending matters too: reminders wait until every account's files are read.
                scanner.on('changed', () => this.refresh()).on('progress', () => scanner.progress.total === 0 && this.refresh());
                this.listened.add(scanner);
            }
            out.push({ account: a, scanner });
        }
        return out;
    }

    // The active account's own part of its chats: what its limits, estimates and alerts count. With Main's chats
    // shared, the others' replies in them are left out (session files name their owner). The runtime passes its own
    // scanner: it calls this while it is being made, before the dashboard has it (on 2026-12-09 that stopped Headroom
    // from starting).
    limitFiles(list = accounts(), scanner = this.scanner): SessionFile[] {
        const active = list.find((a) => a.active);
        if (!active?.accountUuid) return scanner.all();
        return ownedBy(scanner.all(), active.accountUuid, fallbackOwner(list, active));
    }

    // Every account's session files, for the activity sections, the stopped sessions and the notifications. A file
    // last written by an account the panel doesn't use now carries that account's name (SessionFile.account).
    private allFiles(list = accounts()): SessionFile[] {
        const out = labelFiles(this.scanner.all(), list, list.find((a) => a.active));
        for (const o of this.others(list)) out.push(...labelFiles(o.scanner.all(), list, o.account));
        return out;
    }

    // Stopped sessions waiting for a reset, on every account (a chat left open on one keeps its account). The next
    // reset first.
    private paused(): ViewLimit[] {
        const dismissed = new Set(this.ctx.globalState.get<string[]>('dismissed', []));
        const reachable = new Set(this.scanner.all().map((f) => f.sessionId));
        return pausedLimits(this.allFiles(), dismissed, Date.now(), inThisWindow, this.lifted()).map((l) => ({ ...l, needsSwitch: l.accountId !== null && !reachable.has(l.sessionId) }));
    }

    private history(list: AccountView[], since: number): ViewLimit[] {
        return limitHistory(this.allFiles(list), since, inThisWindow, this.lifted());
    }

    // Whether a stop was lifted early (liftedAt), judged on the figures of the account that hit it: the stop's owner,
    // else the account whose copy of the file it is, else the active one. The figures are read once a second at most:
    // paused(), the status bar and the reminders all ask within one refresh.
    private liftedMemo: { at: number; fn: Lifted } | null = null;
    // The saved sightings, read afresh each time (another window may have added some), as long as a stop can stay in
    // the Limits tab.
    private savedLifts(now: number): Map<string, number> {
        const saved = this.ctx.globalState.get<Record<string, number>>(LIFTED_KEY) ?? {};
        // Kept while the Limits tab or the history can show the stop: the history keeps a stop after a lift apart.
        const keep = Math.max(PAUSED_WINDOW_MS, (historyDays() + 1) * DAY);
        return new Map(Object.entries(saved).filter(([, at]) => typeof at === 'number' && now - at < keep));
    }
    lifted(): Lifted {
        const now = Date.now();
        if (this.liftedMemo && now - this.liftedMemo.at < 1000) return this.liftedMemo.fn;
        const seen = this.savedLifts(now);
        // Each account's figures as accounts() read them (AccountView.usage), so the files aren't read twice.
        const list = accounts();
        const active = list.find((a) => a.active);
        const byUuid = new Map<string, AccountView>();
        const byId = new Map<string, AccountView>();
        for (const a of list) {
            byId.set(a.id, a);
            if (a.accountUuid) byUuid.set(a.accountUuid, a);
        }
        // A stop that names no owner, or one not among the accounts, goes by the file: its account (SessionFile.accountId),
        // else whoever wrote the active folder's files before they named an owner (Main for Main's folder, shared or
        // not: not simply the active account, which may have switched since). An unknown owner only when that
        // account's own id isn't known: it may be the owner. One known to be someone else's isn't judged on.
        const folderOwner = fallbackOwner(list, active);
        const figuresOf = (l: LimitEvent, f: SessionFile) => {
            const owner = l.owner ? byUuid.get(l.owner) : undefined;
            if (owner) return owner.usage;
            const home = f.accountId ? byId.get(f.accountId) : (folderOwner ? byUuid.get(folderOwner) : undefined) ?? active;
            return home && !(l.owner && home.accountUuid) ? home.usage : null;
        };
        const fn = rememberLifts(seen, (l, f) => liftedAt(l, figuresOf(l, f)));
        // A new sighting is saved at once, merged with what other windows saved meanwhile (the earliest time wins), and
        // without the old ones.
        const saving: Lifted = (l, f) => {
            const size = seen.size;
            const at = fn(l, f);
            if (seen.size !== size) {
                const merged = this.savedLifts(Date.now());
                for (const [id, t] of seen) merged.set(id, Math.min(t, merged.get(id) ?? t));
                void this.ctx.globalState.update(LIFTED_KEY, Object.fromEntries(merged));
            }
            return at;
        };
        this.liftedMemo = { at: now, fn: saving };
        return saving;
    }

    // A limit has stopped one of the active account's chats and isn't lifted: the figures are watched more often.
    stopInForce(files: SessionFile[]): boolean {
        // Not for a stop you dismissed: you gave up waiting on it.
        const dismissed = new Set(this.ctx.globalState.get<string[]>('dismissed', []));
        if (dismissed.size) files = files.map((f) => (f.limits.some((l) => dismissed.has(l.id)) ? { ...f, limits: f.limits.filter((l) => !dismissed.has(l.id)) } : f));
        const s = activeStops(files, Date.now(), this.lifted());
        return s.fiveHour !== null || s.weekly !== null;
    }

    private findLimit(id: string): ViewLimit | undefined {
        return findLimit(this.allFiles(), id, inThisWindow, this.lifted());
    }

    // Every added account with no chats of its own shares Main's (asked for on 2026-12-09: by default, no button):
    // its chat folders become links to Main's. One that fails is tried again 10 minutes later, and its card says why.
    // Only accounts added in Headroom: a folder set in the panel's setting by hand is the user's to arrange.
    readonly shareErrors = new Map<string, { at: number; message: string }>();
    private shareChats(): void {
        for (const a of accounts()) {
            if (!a.added || a.configDir === null || a.history !== 'empty') continue;
            const failed = this.shareErrors.get(a.id);
            if (failed && Date.now() - failed.at < 10 * 60_000) continue;
            this.scanners.release(a.folder); // Headroom's own watcher on the folder goes first
            try {
                shareHistory(a.configDir);
                this.shareErrors.delete(a.id);
            } catch (e) {
                this.shareErrors.set(a.id, { at: Date.now(), message: (e as Error).message });
                // Its scanner was stopped for the swap: the active account's runtime needs one again.
                if (a.active) restartRuntime();
                continue;
            }
            accountsMemo = undefined;
            // The active account's scanner read the old folder: start it again on Main's.
            if (a.active) restartRuntime();
        }
    }

    // A removed account: stops its /usage run and deletes what Headroom kept for it (its report, and its scan cache if
    // it had its own chats). Its Claude Code folder is the user's and stays.
    private forget(id: string): void {
        if (id === 'main') return;
        accountsMemo = undefined;
        this.others(); // stops the scanner it no longer needs
        this.otherRefreshers.get(id)?.dispose();
        this.otherRefreshers.delete(id);
        try {
            fs.rmSync(storageFor(this.ctx, id), { recursive: true, force: true });
        } catch {
            // Best effort: it's only a cache.
        }
    }

    // Watches every account's config file but the active one's (the runtime watches that), so the Accounts tab shows
    // another account's sign-in or new figures as they come.
    private watchAccounts(list: AccountView[]): void {
        const want = new Map(list.filter((a) => !a.active).map((a) => [a.id, a]));
        for (const [id, stop] of this.accountWatches) {
            if (!want.has(id)) {
                stop();
                this.accountWatches.delete(id);
            }
        }
        for (const [id, a] of want) {
            if (this.accountWatches.has(id)) continue;
            const file = configFileOf(a.configDir);
            const listener = () => this.refresh();
            fs.watchFile(file, { interval: 5000 }, listener);
            this.accountWatches.set(id, () => fs.unwatchFile(file, listener));
        }
    }

    state() {
        const c = config();
        const snap = readUsage();
        const list = accounts();
        // The active account's own replies: what its limits and estimates count.
        const files = this.limitFiles(list);
        this.watchAccounts(list);
        // The activity sections take every account's files; the other accounts' plans go into the plan comparison.
        // Every other signed-in account's plan, also those sharing Main's chats (their replies are in the cost too).
        // An account through a cloud provider bills through it: an old Claude sign-in there isn't a plan you pay for.
        const others = list.filter((a) => !a.active && a.signedIn && !a.provider);
        const active = list.find((a) => a.active);
        // Each read once: billing() reads ~/.claude.json and settings.json, and allFiles copies every file's record.
        const bill = billing();
        const provider = activeProvider();
        const all = this.allFiles(list);
        // The plan the comparison uses: the saved figures' (as modelsView), else the account's sign-in.
        const activePlan = snap?.plan ?? active?.plan ?? null;
        return {
            billing: bill,
            billingSetting: c.get<string>('billing', 'auto'),
            // The plans the plan price adds up, each with its US price, for the Settings tab's "$40 a month: 2 Pro plans
            // (Main and Work) at $20 each". The same plans as the comparison in Models and API cost.
            planPrices: planPricesOf([...(active ? [{ name: active.name, plan: activePlan }] : []), ...others]),
            provider,
            // Through a cloud provider /usage doesn't run: a report from before (its tips, a sign-in warning) would stay.
            usage: usageView(all, snap, provider ? null : readUsageReport(this.runtime.storageDir), os.homedir(), Date.now(), planPrice(), files, others.map((a) => a.plan), contextWindows(list), activePlan, this.lifted()),
            paused: this.paused(),
            history: this.history(list, Date.now() - historyDays() * DAY),
            historyDays: historyDays(),
            scanning: { ...this.scanner.progress, nextSweepAt: this.scanner.nextSweepAt },
            refresh: {
                running: this.refresher.running,
                lastRunAt: this.refresher.lastRunAt,
                error: this.refresher.lastError,
                // When the next background /usage runs start, for the countdowns beside "Updated at".
                next: this.refresher.nextRuns(snap?.fetchedAt ?? null, lastReplyAt(files), this.stopInForce(files)),
            },
            accounts: list.map((a) => ({ ...a, checking: (a.active ? this.refresher : this.otherRefreshers.get(a.id))?.running === true, shareError: this.shareErrors.get(a.id)?.message ?? null })),
            // Chats Claude is working in, on any account: the Accounts tab's Switch waits for them.
            running: runningNow(),
            settings: {
                // The prices editor: the prices in use, the built-in ones (to mark and reset changes), and their date.
                prices: { models: priceTable(), builtIn: builtInPriceSetting(), names: Object.fromEntries(Object.keys(priceTable()).map((k) => [k, modelName(k)])), asOf: PRICES_AS_OF },
                autoContinue: readAutoContinue(),
                settingsPath: settingsPath(),
                hook: { ...hookStatus(), logExists: fs.existsSync(hookLogPath()) },
                remindAtReset: c.get<boolean>('remindAtReset', true),
                notifyContinued: c.get<boolean>('notifyContinued', true),
                refreshUsageMinutes: c.get<number>('refreshUsageMinutes', 5),
                limitAlerts: c.get<boolean>('limitAlerts', true),
                alertPercent: alertPercent(),
                planPrice: planPrice(),
                reminderDelaySeconds: c.get<number>('reminderDelaySeconds', 120),
                continueMessage: c.get<string>('continueMessage', 'Continue'),
                remoteControlTab: c.get<boolean>('remoteControlTab', false),
            },
            // The RC tab (beta, headroom.remoteControlTab): the last 30 days' chats with whether Remote Control is on.
            // Off, Headroom doesn't read the links at all.
            // Remote Control needs a Claude plan's sign-in: with API billing (an API key, a cloud provider) there's none,
            // so the tab stays away whatever the setting says (from Claude Code's docs, 2026-12-11).
            remoteControl: remoteControlAvailable(c.get<boolean>('remoteControlTab', false), bill) ? this.remoteControl(list, all) : null,
            // The Usage tab's sections to show, in order (headroom.usageSections), and the ones collapsed to a summary.
            usageSections: usageSections(c.get('usageSections')),
            collapsedSections: collapsedSections(this.ctx.globalState.get(COLLAPSED_KEY)),
        };
    }

    // Every account's Remote Control links still held by a running Claude process; when any account's can't be read
    // (Claude Code keeps them another way now), the tab says it can't tell rather than showing every chat as off.
    private remoteControl(list: AccountView[], all: SessionFile[]) {
        const live = this.liveLinks(list);
        return { readable: live !== null, chats: chatList(all, os.homedir(), live, Date.now()) };
    }

    // Each account's file's last answer, kept for when the file can't be read (Claude Code writing it): showing every
    // chat as off would offer "+ Remote" on chats that have it, and /remote-control would turn those off.
    private linksByFile = new Map<string, Set<string> | null>();
    // Whether a link's pid is still the process that made it: `pid:procStart` → the answer and when it was checked.
    private sameProcessChecks = new Map<string, { same: boolean; at: number }>();
    private sameProcessRunning = false;
    private liveLinksKey = '';

    private liveLinks(list: AccountView[]): Set<string> | null {
        // Links whose process needs checking, gathered over every account and checked in one PowerShell run.
        const wanted = new Map<string, [number, string]>();
        const found = list.map((a) => {
            const file = configFileOf(a.configDir);
            try {
                const links = remoteControlLinks(file, undefined, undefined, (pid, procStart) => this.sameProcess(pid, procStart, wanted));
                this.linksByFile.set(file, links);
                return links;
            } catch {
                return this.linksByFile.get(file) ?? new Set<string>();
            }
        });
        this.checkProcesses(wanted);
        const live = found.some((l) => l === null) ? null : new Set(found.flatMap((l) => [...l!]));
        this.liveLinksKey = live === null ? 'unknown' : [...live].sort().join(',');
        return live;
    }

    // Known, or undefined until a check answers (Windows only; elsewhere always undefined, and the boot time decides).
    // An answer is checked again after 5 minutes: a process that ended and gave its pid to another in the meantime
    // would fool a lasting answer. Until the new answer comes, the old one stands.
    private sameProcess(pid: number, procStart: string, wanted: Map<string, [number, string]>): boolean | undefined {
        if (process.platform !== 'win32') return undefined;
        const key = `${pid}:${procStart}`;
        const known = this.sameProcessChecks.get(key);
        if (!known || Date.now() - known.at >= 5 * 60_000) wanted.set(key, [pid, procStart]);
        return known?.same;
    }

    // One PowerShell run for every link that needs it, one run at a time. A run that fails caches nothing, so the links
    // keep their last answer (or the boot-time rule) and are tried again next time.
    private checkProcesses(wanted: Map<string, [number, string]>): void {
        if (wanted.size === 0 || this.sameProcessRunning) return;
        this.sameProcessRunning = true;
        void processStarts([...wanted.values()].map(([pid]) => pid)).then((starts) => {
            this.sameProcessRunning = false;
            if (!starts) return;
            const now = Date.now();
            let changed = false;
            for (const [key, [pid, procStart]] of wanted) {
                const same = starts.get(pid) === procStart;
                if (this.sameProcessChecks.get(key)?.same !== same) changed = true;
                this.sameProcessChecks.set(key, { same, at: now });
            }
            // Answers for links that have gone (their entries left ~/.claude.json) aren't needed again.
            for (const [key, v] of this.sameProcessChecks) if (now - v.at > 30 * 60_000) this.sameProcessChecks.delete(key);
            if (changed) this.refresh();
        });
    }

    // A Claude process that was killed writes nothing, so no file change shows its link has gone: every 30 seconds,
    // while the RC tab is on and showing, the links are worked out again and the panel updated when they changed.
    private recheckLinks(): void {
        if (!this.runtime || !this.view?.visible || !remoteControlAvailable(config().get<boolean>('remoteControlTab', false), billing())) return;
        const before = this.liveLinksKey;
        this.liveLinks(accounts());
        if (this.liveLinksKey !== before) this.refresh();
    }

    // Coalesces bursts of changes (a session writing many lines) into one update.
    refresh(): void {
        if (this.refreshTimer) return;
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = undefined;
            this.shareChats();
            this.post();
            this.updateStatus();
            this.scheduleReminders();
        }, 300);
    }

    // Only to a view that's showing: a hidden view's page is unloaded, and it gets the state when it's shown again.
    post(): void {
        if (!this.view?.visible || !this.runtime) return;
        void this.view.webview.postMessage({ type: 'state', state: this.state() });
    }

    resolve(view: vscode.WebviewView): void {
        this.view = view;
        const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
        view.webview.options = { enableScripts: true, localResourceRoots: [media] };
        view.webview.html = webviewHtml(view.webview, media);
        view.webview.onDidReceiveMessage((m) => this.onMessage(m));
        view.onDidChangeVisibility(() => (view.visible ? this.post() : (this.webviewReady = false)));
        view.onDidDispose(() => {
            this.view = undefined;
            this.webviewReady = false;
        });
    }

    private async onMessage(m: any): Promise<void> {
        switch (m?.type) {
            case 'ready':
                this.webviewReady = true;
                this.post();
                this.sendPendingTab();
                break;
            case 'continue':
            case 'open': {
                const l = this.findLimit(m.id);
                if (l) await this.openSession(l, m.type === 'continue');
                break;
            }
            case 'dismiss':
                await this.dismiss(m.id);
                break;
            case 'openSession':
            case 'remoteControl': {
                // From "Biggest requests" and the RC tab: opens the session without typing anything. Remote Control types
                // the panel's /remote-control command, which turns it on (the user presses Enter).
                const s = this.allFiles().find((f) => f.kind === 'session' && f.sessionId === m.sessionId);
                if (s) {
                    await this.openSession(
                        {
                            sessionId: s.sessionId,
                            cwd: s.cwd,
                            title: s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session',
                            project: s.cwd ? path.basename(s.cwd) : 'its folder',
                            inThisWindow: inThisWindow(s.cwd),
                            account: s.account ?? null,
                            accountId: s.accountId ?? null,
                        },
                        m.type === 'remoteControl' ? REMOTE_CONTROL : false,
                    );
                }
                break;
            }
            case 'setAutoContinue':
                await this.setAutoContinue(m.value === true);
                this.post();
                break;
            case 'installHook':
                await this.setAutoContinue(true);
                this.post();
                break;
            case 'openHookLog':
                await vscode.window.showTextDocument(vscode.Uri.file(hookLogPath()));
                break;
            case 'setOption':
                if (['remindAtReset', 'notifyContinued', 'reminderDelaySeconds', 'continueMessage', 'refreshUsageMinutes', 'limitAlerts', 'alertPercent', 'planPrice', 'billing', 'remoteControlTab'].includes(m.key)) {
                    await config().update(m.key, m.value, vscode.ConfigurationTarget.Global);
                }
                break;
            case 'setUsageSections':
                // A list from the panel (shown sections in order), or undefined for the default.
                if (m.value === undefined) await clearSetting('usageSections');
                else await config().update('usageSections', usageSections(m.value), settingScope('usageSections').target);
                break;
            case 'setCollapsed':
                // The whole list, as the panel shows it, so two quick clicks can't undo each other. In globalState,
                // not the panel's own state, so a collapsed section stays so after VS Code restarts.
                if (Array.isArray(m.value)) await this.ctx.globalState.update(COLLAPSED_KEY, collapsedSections(m.value));
                this.post();
                break;
            case 'setPrice':
                // One figure of one model in the Settings tab's prices editor; only changed models are stored, in the
                // settings that hold headroom.prices now (a workspace's, if it sets them, else the user's).
                if (typeof m.model === 'string' && typeof m.field === 'string' && typeof m.value === 'number' && Number.isFinite(m.value) && m.value >= 0) {
                    const { value, target } = settingScope('prices');
                    await config().update('prices', withPrice(value, m.model, m.field, m.value), target);
                }
                break;
            case 'resetPrice':
                if (typeof m.model === 'string') {
                    const { value, target } = settingScope('prices');
                    await config().update('prices', withoutPrice(value, m.model), target);
                } else {
                    // Every scope that sets prices, so nothing is left to override the list prices.
                    await clearSetting('prices');
                }
                break;
            case 'rescan':
                this.scanner.rescan();
                break;
            case 'checkUsage':
                // The sign-in banner's "Check again".
                if (!this.refresher.checkNow()) {
                    vscode.window.setStatusBarMessage('Headroom checked /usage less than a minute ago: the banner shows that check.', 5000);
                }
                break;
            case 'openSettingsFile':
                await vscode.window.showTextDocument(vscode.Uri.file(settingsPath()));
                break;
            case 'switchAccount': {
                const a = accounts().find((x) => x.id === m.id);
                if (a) await switchAccount(a);
                break;
            }
            case 'addAccount':
                await addAccount();
                break;
            case 'renameAccount': {
                const a = accounts().find((x) => x.id === m.id);
                if (a) await renameAccount(a);
                break;
            }
            case 'removeAccount': {
                const a = accounts().find((x) => x.id === m.id);
                if (a && (await removeAccount(a))) this.forget(a.id);
                break;
            }
            case 'signInAccount': {
                const a = accounts().find((x) => x.id === m.id);
                if (a) openSignIn(a);
                break;
            }
            case 'checkAccount': {
                const a = accounts().find((x) => x.id === m.id);
                if (a) this.checkAccount(a);
                break;
            }
        }
    }

    // Runs /usage for an account now (at most once a minute per account), so its figures in the Accounts tab are fresh
    // even when it isn't the active one.
    private checkAccount(a: AccountView): void {
        const r = a.active
            ? this.refresher
            : this.otherRefreshers.get(a.id) ??
              (() => {
                  const made = new UsageRefresher(storageFor(this.ctx, a.id), () => this.post(), () => false, a.configDir);
                  this.otherRefreshers.set(a.id, made);
                  return made;
              })();
        if (!r.checkNow()) vscode.window.setStatusBarMessage(`Headroom checked ${a.name}'s usage less than a minute ago.`, 5000);
        this.post();
    }

    // Opens a tab (usage, cache, tips, limits, accounts or settings) once the view is showing.
    showTab(tab: string | undefined): void {
        if (!tab) return;
        this.pendingTab = tab;
        this.sendPendingTab();
    }

    private sendPendingTab(): void {
        if (!this.pendingTab || !this.view?.visible || !this.webviewReady) return;
        void this.view.webview.postMessage({ type: 'showTab', tab: this.pendingTab });
        this.pendingTab = undefined;
    }

    private async dismiss(id: string): Promise<void> {
        const d = this.ctx.globalState.get<string[]>('dismissed', []);
        if (!d.includes(id)) await this.ctx.globalState.update('dismissed', [...d, id].slice(-500));
        this.refresh();
    }

    // On: sets Claude Code's autoContinueAtUsageLimit and installs the hook, after asking, since it changes Claude
    // Code's settings file. Off: turns the setting off and removes the hook. For the active account's folder.
    private async setAutoContinue(on: boolean): Promise<void> {
        forgetHookRestore(this.ctx.globalStorageUri.fsPath);
        try {
            if (!on) {
                writeAutoContinue(false);
                removeHook();
                return;
            }
            if (!hookStatus().installed || hookStatus().problem) {
                const pick = await vscode.window.showInformationMessage(
                    'Continue automatically at usage limit?',
                    {
                        modal: true,
                        detail:
                            `Headroom will change Claude Code's settings file (${settingsPath()}):\n\n` +
                            '• Set autoContinueAtUsageLimit to true. Claude Code acts on it in the terminal.\n' +
                            `• Add a hook that runs Headroom's script (${hookScriptPath()}) when a limit stops a session and when a session is opened again. This does the same in the VS Code panel.\n\n` +
                            'When a usage limit stops a session, the script waits until the limit resets and then tells Claude to continue the task. ' +
                            "It doesn't wait more than 8 hours, so it won't continue after a weekly limit. " +
                            'Turning the switch off, or uninstalling Headroom, removes the hook.',
                    },
                    'Turn On',
                );
                if (pick !== 'Turn On') return;
                installHook(this.ctx.asAbsolutePath('hook/auto-continue.js'));
            }
            writeAutoContinue(true);
        } catch (e) {
            void vscode.window.showErrorMessage(`Couldn't change ${settingsPath()}: ${(e as Error).message}`);
        }
    }

    // Claude Code only types a prompt into the session's input; it never sends one for another extension. If the
    // session is already open in a panel, Claude Code brings that panel forward and leaves its input alone.
    // `withMessage`: true types the continue message, a string types that prompt (REMOTE_CONTROL).
    async openSession(l: Pick<ViewLimit, 'sessionId' | 'cwd' | 'title' | 'project' | 'inThisWindow'> & { account?: string | null; accountId?: string | null }, withMessage: boolean | string): Promise<void> {
        const verb = withMessage === REMOTE_CONTROL ? 'turn on Remote Control in' : withMessage ? 'continue' : 'open';
        // A session on another account that doesn't share Main's chats is in that account's folder: the panel finds it
        // only after switching back. One in the active account's chat folder (shared) opens as it is, and goes on with
        // the active account.
        const reachable = this.scanner.all().some((f) => f.kind === 'session' && f.sessionId === l.sessionId);
        if (l.accountId && !reachable) {
            const target = accounts().find((a) => !a.active && a.id === l.accountId);
            if (!target) return;
            const pick = await vscode.window.showInformationMessage(
                `"${l.title}" is a session on your ${target.name} account, and the Claude Code panel uses another one now. Switch to ${target.name} to ${verb} it?`,
                'Switch and Open',
            );
            if (pick !== 'Switch and Open') return;
            if (!(await switchAccount(target))) return;
            return this.openSession({ ...l, account: null, accountId: null }, withMessage);
        }
        if (!l.inThisWindow && l.cwd) {
            const pick = await vscode.window.showInformationMessage(
                `"${l.title}" is a session in ${l.project}. Open that folder to ${verb} it there.`,
                'Open Folder',
            );
            if (pick === 'Open Folder') {
                await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(l.cwd), { forceNewWindow: true });
            }
            return;
        }
        const message = typeof withMessage === 'string' ? withMessage : withMessage ? config().get<string>('continueMessage', 'Continue') || 'Continue' : undefined;
        try {
            await vscode.commands.executeCommand(CLAUDE_OPEN, l.sessionId, message);
            if (withMessage === REMOTE_CONTROL) {
                vscode.window.setStatusBarMessage(`Press Enter in the Claude Code panel to send ${REMOTE_CONTROL}. If the chat was open already, type it there.`, 15000);
            }
        } catch (e) {
            void vscode.window.showErrorMessage(`Couldn't open the session in Claude Code: ${(e as Error).message}`);
        }
    }

    // While the session files are still being read (the first scan after installing takes a few seconds), the paused
    // sessions and the pace estimates are incomplete: alerts and reminders wait for the scan to finish.
    private scanning(): boolean {
        return this.scanner.progress.total > 0 || this.others().some((o) => o.scanner.progress.total > 0);
    }

    private updateStatus(): void {
        if (!this.runtime) return;
        const now = Date.now();
        const files = this.limitFiles();
        // Every account's conversations, like the Cache tab.
        show(this.cacheStatus, cacheWarning(cacheStates(this.allFiles(), now, DAY, os.homedir(), contextWindows()), now));
        // Usage limits, their alerts and the paused-session countdown are a plan's: API billing has none.
        const plan = billing() === 'plan';
        if (plan && config().get<boolean>('limitAlerts', true) && !this.scanning()) {
            // Each alert shows once per limit window and kind, in one VS Code window only; the ones new now share one
            // notification. Another account's limits are its own, so its keys name it (Main's keep their old form).
            const prefix = this.runtime.id === 'main' ? '' : `${this.runtime.id}:`;
            const fresh = limitAlerts(limitsView(readUsage(), files, now, undefined, undefined, this.lifted()), now, alertPercent()).filter((a) => this.shown.claim(`alert:${prefix}${a.key}`));
            const text = alertNotice(fresh);
            if (text) {
                // With another account to go to, the alert offers it; nothing switches unless you click.
                const others = accounts().filter((a) => !a.active);
                const buttons = others.length > 0 ? ['Switch Account', 'Open Dashboard'] : ['Open Dashboard'];
                void vscode.window.showWarningMessage(text, ...buttons).then(async (pick) => {
                    if (pick === 'Switch Account') await pickAndSwitch();
                    else if (pick === 'Open Dashboard') await vscode.commands.executeCommand('headroom.show', 'usage');
                });
            }
        }
        if (plan && config().get<boolean>('notifyContinued', true) && !this.scanning()) this.notifyContinued(now);
        show(this.status, plan ? pausedStatus(this.paused(), now) : null);
    }

    // Tells when sessions a limit stopped went on by themselves after the reset, in one notification. Only one VS Code
    // window shows each: the first to claim it.
    private notifyContinued(now: number): void {
        const fresh = autoContinued(this.allFiles(), now, inThisWindow, this.lifted()).filter((p) => now >= continuedDueAt(p) && this.shown.claim(`continued:${p.id}`));
        if (fresh.length === 0) return;
        const open = fresh.length === 1 ? 'Open Session' : 'Show Sessions';
        void vscode.window.showInformationMessage(continuedText(fresh), open).then(async (pick) => {
            if (pick === 'Open Session') await this.openSession(fresh[0], false);
            else if (pick === 'Show Sessions') await vscode.commands.executeCommand('headroom.show', 'limits');
        });
    }

    private dueAt(p: ViewLimit): number | null {
        return reminderDueAt(p, Math.max(0, Number(config().get<number>('reminderDelaySeconds', 120)) || 0) * 1000);
    }

    scheduleReminders(): void {
        if (!this.runtime) return;
        const paused = new Map(this.paused().map((p) => [p.id, p]));
        for (const [id, t] of this.timers) {
            const p = paused.get(id);
            // Gone, or due at another time now (reset early): the timer goes, and is set again below.
            if (!p || this.dueAt(p) !== this.timerDue.get(id)) {
                clearTimeout(t);
                this.timers.delete(id);
                this.timerDue.delete(id);
            }
        }
        if (!config().get<boolean>('remindAtReset', true) || billing() === 'api') {
            for (const t of this.timers.values()) clearTimeout(t);
            this.timers.clear();
            this.timerDue.clear();
            return;
        }
        if (this.scanning()) return; // scheduled once the scan is done
        for (const p of paused.values()) {
            const due = this.dueAt(p);
            if (due === null || this.timers.has(p.id) || this.shown.has(p.id)) continue;
            if (Date.now() - due > REMIND_LATE_MS) continue; // long past: the Limits tab shows it
            const wait = Math.min(Math.max(0, due - Date.now()), 2_000_000_000);
            this.timerDue.set(p.id, due);
            this.timers.set(
                p.id,
                setTimeout(() => {
                    this.timers.delete(p.id);
                    this.timerDue.delete(p.id);
                    if (Date.now() < due) {
                        this.scheduleReminders(); // a wait longer than a timer can hold
                        return;
                    }
                    void this.remindDue();
                }, wait),
            );
        }
    }

    // Reminds about every paused session whose reminder is due now, in one notification. Only one VS Code window shows
    // each: the first to claim it.
    private async remindDue(): Promise<void> {
        if (!config().get<boolean>('remindAtReset', true)) return;
        const now = Date.now();
        const due = this.paused().filter((p) => reminderDueNow(this.dueAt(p), now) && this.shown.claim(p.id));
        if (due.length === 0) return;
        if (due.length === 1) {
            const pick = await vscode.window.showInformationMessage(reminderText(due), 'Continue', 'Dismiss');
            if (pick === 'Continue') await this.openSession(due[0], true);
            else if (pick === 'Dismiss') await this.dismiss(due[0].id);
            return;
        }
        const pick = await vscode.window.showInformationMessage(reminderText(due), 'Show Sessions', 'Dismiss All');
        if (pick === 'Show Sessions') await vscode.commands.executeCommand('headroom.show', 'limits');
        else if (pick === 'Dismiss All') for (const p of due) await this.dismiss(p.id);
    }
}

function show(item: vscode.StatusBarItem, s: { text: string; tooltip: string } | null): void {
    if (!s) {
        item.hide();
        return;
    }
    item.text = s.text;
    item.tooltip = s.tooltip;
    item.show();
}

// Points the Claude Code panel at an account's folder. Only that one variable in claudeCode.environmentVariables
// changes; the panel reads it for each new or reopened session, and Headroom follows through its configuration event.
async function switchAccount(a: AccountView): Promise<boolean> {
    if (a.active) return true;
    // Not while Claude is working in a chat on any account: the user asked for that (2026-12-08).
    const busy = runningNow();
    if (busy.length > 0) {
        void vscode.window.showWarningMessage(switchBlockedText(busy));
        return false;
    }
    const cc = vscode.workspace.getConfiguration('claudeCode');
    try {
        await cc.update('environmentVariables', withConfigDir(cc.get('environmentVariables', []), a.configDir), vscode.ConfigurationTarget.Global);
    } catch (e) {
        void vscode.window.showErrorMessage(`Couldn't switch the Claude Code panel's account: ${(e as Error).message}`);
        return false;
    }
    const who = a.email ? `${a.name} (${a.email})` : a.name;
    if (a.provider) {
        void vscode.window.showInformationMessage(`Switched to ${who}, which runs Claude Code through ${a.provider}. New and reopened Claude Code sessions use it; sessions already open keep their account.`);
        return true;
    }
    if (!a.signedIn) {
        void vscode.window.showInformationMessage(`Switched to ${who}, which isn't signed in yet. Sign in from the Accounts tab before starting a session.`);
        return true;
    }
    const text = `Switched to ${who}. New and reopened Claude Code sessions use it; sessions already open keep their account.`;
    // Claude Code keeps the setting per account: one turned on for Main isn't on here.
    if (a.autoContinue) {
        void vscode.window.showInformationMessage(text);
    } else {
        void vscode.window
            .showInformationMessage(`${text} Continue automatically at usage limit is off for this account.`, 'Open Limits Tab')
            .then((pick) => (pick ? vscode.commands.executeCommand('headroom.show', 'limits') : undefined));
    }
    return true;
}

// From the alert's Switch Account: the other account when there's one, else a list with each account's usage.
async function pickAndSwitch(): Promise<void> {
    const others = accounts().filter((a) => !a.active);
    if (others.length === 0) return;
    // Say so before offering a list that can't be used.
    const busy = runningNow();
    if (busy.length > 0) {
        void vscode.window.showWarningMessage(switchBlockedText(busy));
        return;
    }
    if (others.length === 1) {
        await switchAccount(others[0]);
        return;
    }
    const pick = await vscode.window.showQuickPick(
        others.map((a) => ({ label: a.name, description: a.email ?? undefined, detail: [a.plan ? `${a.plan} plan` : null, usageWords(a)].filter(Boolean).join(' · '), account: a })),
        { placeHolder: 'Switch the Claude Code panel to which account?' },
    );
    if (pick) await switchAccount(pick.account);
}

function addedAccounts(): AccountEntry[] {
    return accountEntries(config().get('accounts', []));
}

// A name for an account, asked for; null when cancelled.
async function askName(prompt: string, value?: string): Promise<string | null> {
    const name = await vscode.window.showInputBox({
        prompt,
        value,
        placeHolder: 'For example: Work',
        validateInput: (v) => (v.trim() ? null : 'Give the account a name.'),
    });
    return name ? name.trim() : null;
}

// Makes a folder for a new account, adds it to headroom.accounts, and opens the terminal to sign in there.
async function addAccount(): Promise<void> {
    const name = await askName('A name for the new Claude account');
    if (!name) return;
    const configDir = newAccountFolder(name);
    try {
        fs.mkdirSync(configDir, { recursive: true });
    } catch (e) {
        void vscode.window.showErrorMessage(`Couldn't make ${configDir}: ${(e as Error).message}`);
        return;
    }
    // A new account shares Main's chats from the start: every chat shows and reopens whichever account is active.
    try {
        shareHistory(configDir);
    } catch {
        // It keeps chats of its own; the Accounts tab offers sharing later.
    }
    await config().update('accounts', [...addedAccounts(), { name, configDir }], vscode.ConfigurationTarget.Global);
    const added = accounts().find((a) => a.configDir !== null && samePath(a.configDir, configDir));
    if (added) openSignIn(added);
}

async function renameAccount(a: AccountView): Promise<void> {
    const name = await askName(`A new name for ${a.name}`, a.name);
    if (!name || name === a.name) return;
    if (a.configDir === null) await config().update('mainAccountName', name, vscode.ConfigurationTarget.Global);
    else if (a.added) {
        await config().update(
            'accounts',
            addedAccounts().map((e) => (samePath(e.configDir, a.configDir!) ? { ...e, name } : e)),
            vscode.ConfigurationTarget.Global,
        );
    } else {
        // A folder set in the panel's setting by hand: adding it names it.
        await config().update('accounts', [...addedAccounts(), { name, configDir: a.configDir }], vscode.ConfigurationTarget.Global);
    }
}

// Takes an account out of Headroom's list. Its folder (and the sign-in in it) stays: deleting that is the user's.
// Whether it was removed.
async function removeAccount(a: AccountView): Promise<boolean> {
    if (!a.added || a.configDir === null) return false;
    const pick = await vscode.window.showWarningMessage(
        `Remove ${a.name} from Headroom?`,
        {
            modal: true,
            detail:
                `Headroom stops listing it${a.active ? ', and the Claude Code panel goes back to your Main account' : ''}. ` +
                `Its folder, ${a.configDir}, and the sign-in and sessions in it stay on your computer: delete the folder yourself to remove them.`,
        },
        'Remove',
    );
    if (pick !== 'Remove') return false;
    if (a.active) {
        const main = accounts().find((x) => x.configDir === null);
        if (main && !(await switchAccount(main))) return false;
    }
    // Its links to Main's chats go, so deleting its folder later can't reach them: also after a share that stopped
    // halfway, which doesn't read as shared.
    if (fs.existsSync(a.configDir)) {
        try {
            unshareHistory(a.configDir);
        } catch {
            // Its folder stays as it was; Main's chats are untouched either way.
        }
    }
    await config().update(
        'accounts',
        addedAccounts().filter((e) => !samePath(e.configDir, a.configDir!)),
        vscode.ConfigurationTarget.Global,
    );
    return true;
}

// A terminal running Claude Code in the account's folder, to sign in there. Claude Code keeps the login in that
// folder itself; Headroom never sees it.
function openSignIn(a: AccountView): void {
    const terminal = vscode.window.createTerminal({
        name: `Claude sign-in: ${a.name}`,
        shellPath: claudeExecutable(),
        cwd: os.homedir(),
        env: a.configDir === null ? {} : { CLAUDE_CONFIG_DIR: a.configDir },
    });
    terminal.show();
    void vscode.window.showInformationMessage(
        `Sign in to the account for ${a.name} in the terminal: Claude Code asks when it starts, or type /login. Then type /exit. Headroom shows the account as soon as Claude Code has saved the sign-in.`,
    );
}

// The copy installed under the extension's old ID (see oldCopy.ts) registers the same commands and view, so this copy
// can't start beside it: offer to uninstall it.
async function askToRemoveOldCopy(): Promise<void> {
    const pick = await vscode.window.showWarningMessage(
        `Headroom has a new extension ID, and the older copy (${OLD_EXTENSION_ID}) is still installed. ` +
            'Uninstall the older copy, then reload the window, to start the new one. Your settings stay.',
        'Uninstall Older Copy',
    );
    if (pick !== 'Uninstall Older Copy') return;
    // Another window may have uninstalled it already; then only the reload is left.
    if (vscode.extensions.getExtension(OLD_EXTENSION_ID)) {
        try {
            await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', OLD_EXTENSION_ID);
        } catch (e) {
            void vscode.window.showErrorMessage(
                `Headroom couldn't uninstall the older copy (${(e as Error).message}). ` +
                    `Uninstall "${OLD_EXTENSION_ID}" from the Extensions view, then reload the window.`,
            );
            return;
        }
    }
    const reload = await vscode.window.showInformationMessage('The older copy of Headroom is uninstalled.', 'Reload Window');
    if (reload === 'Reload Window') await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

// The old copy's uninstall script (0.4.1 and earlier) takes the auto-continue hook out of every Claude Code folder at
// a full restart of VS Code, after this copy has started. While the old copy is on disk, note where the hook is; once
// it has gone, put the hook back there (oldCopy.ts). Checked at the start and every minute until done.
function watchOldCopyHooks(ctx: vscode.ExtensionContext): void {
    const storage = ctx.globalStorageUri.fsPath;
    const extensionsDir = path.dirname(ctx.extensionPath);
    if (oldCopyOnDisk(extensionsDir)) noteHookedFolders(storage, hookedFolders());
    const check = (): boolean => {
        const due = hookRestoreDue(storage, extensionsDir);
        if (!due) return false;
        const restored = restoreHooks(due, ctx.asAbsolutePath('hook/auto-continue.js'));
        forgetHookRestore(storage);
        if (restored.length > 0) {
            void vscode.window.showInformationMessage(
                `Headroom put Continue automatically at usage limit back on in ${restored.length === 1 ? '1 account' : `${restored.length} accounts`}: uninstalling its older copy had turned it off.`,
            );
        }
        return true;
    };
    if (check()) return;
    const timer = setInterval(() => {
        if (check()) clearInterval(timer);
    }, 60_000);
    ctx.subscriptions.push({ dispose: () => clearInterval(timer) });
}

export function activate(ctx: vscode.ExtensionContext): void {
    if (ctx.extension.id.toLowerCase() !== OLD_EXTENSION_ID && vscode.extensions.getExtension(OLD_EXTENSION_ID)) {
        void askToRemoveOldCopy();
        return;
    }
    copyOldStorage(ctx.globalStorageUri.fsPath);
    watchOldCopyHooks(ctx);
    if (ctx.globalState.get('scanCache') !== undefined) void ctx.globalState.update('scanCache', undefined); // before 0.4
    // Before any scanner starts: the scan cache is kept per set of prices.
    setPrices(config().get('prices'));
    const dashboard = new Dashboard(ctx);

    // The runtime for the active account, started again when the panel's account changes (from the Accounts tab, the
    // alert, another window, or the setting edited by hand).
    let runtime: AccountRuntime | undefined;
    const start = (force = false) => {
        const dir = currentAccountDir();
        if (!force && runtime && runtime.configDir === dir) return;
        runtime?.dispose();
        setActiveConfigDir(dir);
        runtime = new AccountRuntime(ctx, dashboard, dashboard.scanners, dir);
        dashboard.attach(runtime);
    };
    start();
    restartRuntime = () => start(true);

    ctx.subscriptions.push(
        { dispose: () => runtime?.dispose() },
        vscode.window.registerWebviewViewProvider('headroom.view', { resolveWebviewView: (v) => dashboard.resolve(v) }),
        // A status bar item passes the tab to open; the command palette passes nothing.
        vscode.commands.registerCommand('headroom.show', async (tab?: unknown) => {
            await vscode.commands.executeCommand('headroom.view.focus');
            dashboard.showTab(typeof tab === 'string' ? tab : undefined);
        }),
        vscode.commands.registerCommand('headroom.rescan', () => runtime?.scanner.rescan()),
        vscode.commands.registerCommand('headroom.switchAccount', () => pickAndSwitch()),
        vscode.commands.registerCommand('headroom.addAccount', () => addAccount()),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('headroom.prices') && setPrices(config().get('prices'))) dashboard.scanners.rescanAll();
            if (e.affectsConfiguration('headroom') || e.affectsConfiguration('claudeCode.environmentVariables')) accountsMemo = undefined;
            if (e.affectsConfiguration('claudeCode.environmentVariables')) start();
            if (e.affectsConfiguration('headroom') || e.affectsConfiguration('claudeCode.environmentVariables')) dashboard.refresh();
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => dashboard.refresh()),
    );
}

export function deactivate(): void {}
