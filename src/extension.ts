// The VS Code side: the webview view, the status bar items, the dialogs, reminders and alerts, and the wiring
// between them. What they show is worked out in modules that don't import vscode (limitList, usageView), so the
// tests can run it; keep it there.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Scanner } from './scanner';
import { readAutoContinue, settingsPath, watchSettings, writeAutoContinue } from './claudeSettings';
import { hookLogPath, hookScriptPath, hookStatus, installHook, refreshHook, removeHook } from './autoContinueHook';
import { Billing, readAccount, readUsage, watchUsage } from './claudeUsage';
import { UsageRefresher } from './usageRefresh';
import { readUsageReport, reportPath } from './usageReport';
import { activeStops, cacheStates, DAY } from './usageMath';
import { findLimit, limitHistory, pausedLimits, pausedStatus, REMIND_LATE_MS, reminderDueAt, reminderDueNow, reminderText, samePath, ViewLimit } from './limitList';
import { alertNotice, cacheWarning, lastReplyAt, limitAlerts, limitsView, usageView } from './usageView';
import { OnceMarkers } from './onceMarkers';

// Alert and reminder markers older than this are deleted at startup: their limit windows are long over.
const MARKER_MAX_AGE_MS = 30 * DAY;
const CLAUDE_OPEN = 'claude-vscode.editor.open';

function config() {
    return vscode.workspace.getConfiguration('headroom');
}

// The plan price setting as a number: a hand-edited settings.json can hold "17" as text.
function planPrice(): number {
    const v = Number(config().get<number>('planPrice', 0));
    return Number.isFinite(v) && v > 0 ? v : 0;
}

// A Claude plan or API billing: the headroom.billing setting, or what ~/.claude.json says.
function billing(): Billing {
    const s = config().get<string>('billing', 'auto');
    return s === 'plan' || s === 'api' ? s : readAccount().billing;
}

function historyDays(): number {
    return Math.max(1, Number(config().get<number>('historyDays', 7)) || 7);
}

function inThisWindow(cwd: string | null): boolean {
    if (!cwd) return false;
    return (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme === 'file' && samePath(f.uri.fsPath, cwd));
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

class Dashboard {
    refresher: UsageRefresher | undefined;
    private view: vscode.WebviewView | undefined;
    private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    private readonly cacheStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    private readonly timers = new Map<string, NodeJS.Timeout>();
    private refreshTimer: NodeJS.Timeout | undefined;
    // The tab to open once the webview's script is running, and whether it is running now (a hidden view's page is
    // unloaded, and loads again when shown).
    private pendingTab: string | undefined;
    private webviewReady = false;
    // Reminders and alerts already shown, by any window.
    private readonly shown: OnceMarkers;

    constructor(private readonly ctx: vscode.ExtensionContext, private readonly scanner: Scanner) {
        this.shown = new OnceMarkers(vscode.Uri.joinPath(ctx.globalStorageUri, 'reminded').fsPath);
        this.shown.prune(MARKER_MAX_AGE_MS);
        this.status.command = { command: 'headroom.show', title: 'Show Headroom', arguments: ['limits'] };
        this.cacheStatus.command = { command: 'headroom.show', title: 'Show Headroom', arguments: ['cache'] };
        ctx.subscriptions.push(this.status, this.cacheStatus);
        const tick = setInterval(() => this.updateStatus(), 30_000);
        ctx.subscriptions.push({ dispose: () => clearInterval(tick) }, { dispose: () => this.dispose() });
    }

    private dispose(): void {
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        if (this.refreshTimer) clearTimeout(this.refreshTimer);
    }

    private paused(): ViewLimit[] {
        const dismissed = new Set(this.ctx.globalState.get<string[]>('dismissed', []));
        return pausedLimits(this.scanner.all(), dismissed, Date.now(), inThisWindow);
    }

    state() {
        const c = config();
        const files = this.scanner.all();
        const snap = readUsage();
        return {
            billing: billing(),
            billingSetting: c.get<string>('billing', 'auto'),
            usage: usageView(files, snap, readUsageReport(this.ctx.globalStorageUri.fsPath), os.homedir(), Date.now(), planPrice()),
            paused: this.paused(),
            history: limitHistory(files, Date.now() - historyDays() * DAY, inThisWindow),
            historyDays: historyDays(),
            scanning: { ...this.scanner.progress, nextSweepAt: this.scanner.nextSweepAt },
            refresh: this.refresher
                ? {
                      running: this.refresher.running,
                      lastRunAt: this.refresher.lastRunAt,
                      error: this.refresher.lastError,
                      // When the next background /usage runs start, for the countdowns beside "Updated at".
                      next: this.refresher.nextRuns(snap?.fetchedAt ?? null, lastReplyAt(files)),
                  }
                : null,
            settings: {
                autoContinue: readAutoContinue(),
                settingsPath: settingsPath(),
                hook: { ...hookStatus(), logExists: fs.existsSync(hookLogPath()) },
                remindAtReset: c.get<boolean>('remindAtReset', true),
                refreshUsageMinutes: c.get<number>('refreshUsageMinutes', 5),
                limitAlerts: c.get<boolean>('limitAlerts', true),
                planPrice: planPrice(),
                reminderDelaySeconds: c.get<number>('reminderDelaySeconds', 120),
                continueMessage: c.get<string>('continueMessage', 'Continue'),
            },
        };
    }

    // Coalesces bursts of changes (a session writing many lines) into one update.
    refresh(): void {
        if (this.refreshTimer) return;
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = undefined;
            this.post();
            this.updateStatus();
            this.scheduleReminders();
        }, 300);
    }

    // Only to a view that's showing: a hidden view's page is unloaded, and it gets the state when it's shown again.
    post(): void {
        if (!this.view?.visible) return;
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
                const l = findLimit(this.scanner.all(), m.id, inThisWindow);
                if (l) await this.openSession(l, m.type === 'continue');
                break;
            }
            case 'dismiss':
                await this.dismiss(m.id);
                break;
            case 'openSession': {
                // From "Biggest requests": opens the session without typing anything.
                const s = this.scanner.all().find((f) => f.kind === 'session' && f.sessionId === m.sessionId);
                if (s) {
                    await this.openSession(
                        {
                            sessionId: s.sessionId,
                            cwd: s.cwd,
                            title: s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session',
                            project: s.cwd ? path.basename(s.cwd) : 'its folder',
                            inThisWindow: inThisWindow(s.cwd),
                        },
                        false,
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
                if (['remindAtReset', 'reminderDelaySeconds', 'continueMessage', 'refreshUsageMinutes', 'limitAlerts', 'planPrice', 'billing'].includes(m.key)) {
                    await config().update(m.key, m.value, vscode.ConfigurationTarget.Global);
                }
                break;
            case 'rescan':
                this.scanner.rescan();
                break;
            case 'checkUsage':
                // The sign-in banner's "Check again".
                if (this.refresher && !this.refresher.checkNow()) {
                    vscode.window.setStatusBarMessage('Headroom checked /usage less than a minute ago: the banner shows that check.', 5000);
                }
                break;
            case 'openSettingsFile':
                await vscode.window.showTextDocument(vscode.Uri.file(settingsPath()));
                break;
        }
    }

    // Opens a tab (usage, cache, tips, limits or settings) once the view is showing.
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
    // Code's settings file. Off: turns the setting off and removes the hook.
    private async setAutoContinue(on: boolean): Promise<void> {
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
    async openSession(l: Pick<ViewLimit, 'sessionId' | 'cwd' | 'title' | 'project' | 'inThisWindow'>, withMessage: boolean): Promise<void> {
        if (!l.inThisWindow && l.cwd) {
            const pick = await vscode.window.showInformationMessage(
                `"${l.title}" is a session in ${l.project}. Open that folder to ${withMessage ? 'continue' : 'open'} it there.`,
                'Open Folder',
            );
            if (pick === 'Open Folder') {
                await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(l.cwd), { forceNewWindow: true });
            }
            return;
        }
        const message = withMessage ? config().get<string>('continueMessage', 'Continue') || 'Continue' : undefined;
        try {
            await vscode.commands.executeCommand(CLAUDE_OPEN, l.sessionId, message);
        } catch (e) {
            void vscode.window.showErrorMessage(`Couldn't open the session in Claude Code: ${(e as Error).message}`);
        }
    }

    // While the session files are still being read (the first scan after installing takes a few seconds), the paused
    // sessions and the pace estimates are incomplete: alerts and reminders wait for the scan to finish.
    private scanning(): boolean {
        return this.scanner.progress.total > 0;
    }

    private updateStatus(): void {
        const now = Date.now();
        const files = this.scanner.all();
        show(this.cacheStatus, cacheWarning(cacheStates(files, now, DAY, os.homedir()), now));
        // Usage limits, their alerts and the paused-session countdown are a plan's: API billing has none.
        const plan = billing() === 'plan';
        if (plan && config().get<boolean>('limitAlerts', true) && !this.scanning()) {
            // Each alert shows once per limit window and kind, in one VS Code window only; the ones new now share one
            // notification.
            const fresh = limitAlerts(limitsView(readUsage(), files, now), now).filter((a) => this.shown.claim(`alert:${a.key}`));
            const text = alertNotice(fresh);
            if (text) {
                void vscode.window.showWarningMessage(text, 'Open Dashboard', 'Turn Off Alerts').then(async (pick) => {
                    if (pick === 'Open Dashboard') await vscode.commands.executeCommand('headroom.show', 'usage');
                    else if (pick === 'Turn Off Alerts') await config().update('limitAlerts', false, vscode.ConfigurationTarget.Global);
                });
            }
        }
        show(this.status, plan ? pausedStatus(this.paused(), now) : null);
    }

    private dueAt(p: ViewLimit): number | null {
        return reminderDueAt(p, Math.max(0, Number(config().get<number>('reminderDelaySeconds', 120)) || 0) * 1000);
    }

    scheduleReminders(): void {
        const paused = new Map(this.paused().map((p) => [p.id, p]));
        for (const [id, t] of this.timers) {
            if (!paused.has(id)) {
                clearTimeout(t);
                this.timers.delete(id);
            }
        }
        if (!config().get<boolean>('remindAtReset', true) || billing() === 'api') {
            for (const t of this.timers.values()) clearTimeout(t);
            this.timers.clear();
            return;
        }
        if (this.scanning()) return; // scheduled once the scan is done
        for (const p of paused.values()) {
            const due = this.dueAt(p);
            if (due === null || this.timers.has(p.id) || this.shown.has(p.id)) continue;
            if (Date.now() - due > REMIND_LATE_MS) continue; // long past: the Limits tab shows it
            const wait = Math.min(Math.max(0, due - Date.now()), 2_000_000_000);
            this.timers.set(
                p.id,
                setTimeout(() => {
                    this.timers.delete(p.id);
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

export function activate(ctx: vscode.ExtensionContext): void {
    // The scan cache lives in a file of its own: in globalState, VS Code would load its 0.5 MB into every window.
    const cacheFile = vscode.Uri.joinPath(ctx.globalStorageUri, 'scan-cache.json').fsPath;
    if (ctx.globalState.get('scanCache') !== undefined) void ctx.globalState.update('scanCache', undefined); // before 0.4
    const scanner = new Scanner(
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
    );
    const dashboard = new Dashboard(ctx, scanner);
    // Every minute: if the plan-limit figures are too old, have Claude Code fetch them again.
    const refresher = new UsageRefresher(ctx.globalStorageUri.fsPath, () => dashboard.post(), () => billing() === 'api');
    dashboard.refresher = refresher;
    ctx.subscriptions.push(refresher);
    const checkUsage = () => refresher.maybeRun(readUsage()?.fetchedAt ?? null, lastReplyAt(scanner.all()));

    // A new limit stop: fetch the figures now rather than at the next scheduled check.
    let lastStopAt = 0;
    scanner.on('changed', () => {
        dashboard.refresh();
        const s = activeStops(scanner.all(), Date.now());
        const hit = Math.max(s.fiveHour?.hitAt ?? 0, s.weekly?.hitAt ?? 0);
        if (hit > lastStopAt) {
            const first = lastStopAt === 0;
            lastStopAt = hit;
            if (!first || hit > (readUsage()?.fetchedAt ?? 0)) refresher.runNow();
        }
    });
    // Through the same 300 ms wait as changes: every line Claude Code writes starts and ends a read, and building the
    // view for each would rebuild it three times per line.
    scanner.on('progress', () => dashboard.refresh());
    scanner.on('swept', () => {
        dashboard.post();
        checkUsage();
    });

    ctx.subscriptions.push(
        vscode.window.registerWebviewViewProvider('headroom.view', { resolveWebviewView: (v) => dashboard.resolve(v) }),
        // A status bar item passes the tab to open; the command palette passes nothing.
        vscode.commands.registerCommand('headroom.show', async (tab?: unknown) => {
            await vscode.commands.executeCommand('headroom.view.focus');
            dashboard.showTab(typeof tab === 'string' ? tab : undefined);
        }),
        vscode.commands.registerCommand('headroom.rescan', () => scanner.rescan()),
        vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('headroom') && dashboard.refresh()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => dashboard.refresh()),
        watchSettings(() => dashboard.post()),
        watchUsage(() => dashboard.refresh()),
        // Another window's /usage run writes a new report.
        (() => {
            const file = reportPath(ctx.globalStorageUri.fsPath);
            const listener = () => dashboard.refresh();
            fs.watchFile(file, { interval: 5000 }, listener);
            return { dispose: () => fs.unwatchFile(file, listener) };
        })(),
        { dispose: () => scanner.dispose() },
    );

    // A newer Headroom may bring a newer hook script, and a moved editor needs the hook pointed at its program again.
    setTimeout(() => {
        try {
            refreshHook(ctx.asAbsolutePath('hook/auto-continue.js'));
        } catch {
            // The settings file isn't plain JSON, or the folder can't be written: the Limits tab shows the state.
        }
        dashboard.post();
    }, 3000);

    scanner.start();
    checkUsage();
    dashboard.refresh();
}

export function deactivate(): void {}
