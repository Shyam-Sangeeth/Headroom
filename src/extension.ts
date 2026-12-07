import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { LimitEvent, Scanner, SessionFile, Tokens, tokensOf } from './scanner';
import { readAutoContinue, settingsPath, watchSettings, writeAutoContinue } from './claudeSettings';
import { hookLogPath, hookScriptPath, hookStatus, installHook, refreshHook, removeHook } from './autoContinueHook';
import { readUsage, watchUsage } from './claudeUsage';
import { UsageRefresher } from './usageRefresh';
import * as os from 'os';
import { activeStops, cacheStates, DAY, HOUR, spendByKind, spendBySession, sumTokens, windowView } from './usageMath';
import { readUsageReport, reportPath } from './usageReport';

// A cache expiring this soon shows in the status bar.
const CACHE_WARN_MS = 10 * 60_000;

// A session counts as waiting for a reset only for a while after the limit: older ones were left on purpose.
const PAUSED_WINDOW_MS = 8 * 24 * 3600_000;
// A reminder for a session from another folder waits this long, so the window that has that folder open gets it.
const OTHER_WINDOW_DELAY_MS = 15_000;
const CLAUDE_OPEN = 'claude-vscode.editor.open';

export interface ViewLimit {
    id: string;
    sessionId: string;
    title: string;
    project: string;
    cwd: string | null;
    hitAt: number;
    resetsAt: number | null;
    limitLabel: string;
    message: string;
    outcome: LimitEvent['outcome'];
    continuedAt: number | null;
    continuedVia: string | null;
    inThisWindow: boolean;
    hits: number;               // times this limit stopped the session before its reset (retries count)
}

function limitLabel(l: LimitEvent): string {
    const t = l.limitType ?? '';
    if (t === 'five_hour') return '5-hour limit';
    if (t.startsWith('seven_day_opus')) return 'Weekly Opus limit';
    if (t.startsWith('seven_day_sonnet')) return 'Weekly Sonnet limit';
    if (t.startsWith('seven_day')) return 'Weekly limit';
    const m = l.message.toLowerCase();
    if (m.includes('monthly spend')) return 'Monthly spend limit';
    if (m.includes('weekly')) return 'Weekly limit';
    if (m.includes('session limit') || m.includes('5-hour')) return '5-hour limit';
    return 'Usage limit';
}

function samePath(a: string, b: string): boolean {
    const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

function inThisWindow(cwd: string | null): boolean {
    if (!cwd) return false;
    return (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme === 'file' && samePath(f.uri.fsPath, cwd));
}

function toView(s: SessionFile, l: LimitEvent): ViewLimit {
    const title = s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session';
    const project = l.cwd ? path.basename(l.cwd) : path.basename(path.dirname(s.file));
    return {
        id: l.id,
        sessionId: l.sessionId,
        title: title.length > 90 ? title.slice(0, 89) + '…' : title,
        project,
        cwd: l.cwd,
        hitAt: l.hitAt,
        resetsAt: l.resetsAt,
        limitLabel: limitLabel(l),
        message: l.message,
        outcome: l.outcome,
        continuedAt: l.continuedAt,
        continuedVia: l.continuedVia,
        inThisWindow: inThisWindow(l.cwd),
        hits: 1,
    };
}

function config() {
    return vscode.workspace.getConfiguration('headroom');
}

function historyDays(): number {
    return Math.max(1, config().get<number>('historyDays', 7));
}

function formatLeft(ms: number): string {
    const m = Math.max(0, Math.ceil(ms / 60_000));
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
}

class Dashboard {
    refresher: UsageRefresher | undefined;
    private view: vscode.WebviewView | undefined;
    private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    private readonly cacheStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    private readonly timers = new Map<string, NodeJS.Timeout>();
    private refreshTimer: NodeJS.Timeout | undefined;
    private readonly remindedDir: string;

    constructor(private readonly ctx: vscode.ExtensionContext, private readonly scanner: Scanner) {
        this.remindedDir = path.join(ctx.globalStorageUri.fsPath, 'reminded');
        fs.mkdirSync(this.remindedDir, { recursive: true });
        this.status.command = 'headroom.show';
        ctx.subscriptions.push(this.status);
        this.cacheStatus.command = 'headroom.show';
        ctx.subscriptions.push(this.cacheStatus);
        const tick = setInterval(() => this.updateStatus(), 30_000);
        ctx.subscriptions.push({ dispose: () => clearInterval(tick) });
    }

    // Paused sessions: each session's last limit, if nobody has continued since and it isn't old or dismissed.
    paused(): ViewLimit[] {
        const dismissed = new Set(this.ctx.globalState.get<string[]>('dismissed', []));
        const now = Date.now();
        const out: ViewLimit[] = [];
        for (const s of this.scanner.all()) {
            const l = s.limits[s.limits.length - 1];
            if (!l || l.outcome !== 'waiting' || dismissed.has(l.id) || now - l.hitAt > PAUSED_WINDOW_MS) continue;
            out.push(toView(s, l));
        }
        return out.sort((a, b) => (a.resetsAt ?? Infinity) - (b.resetsAt ?? Infinity));
    }

    // The limits hit in the last historyDays days.
    history(): ViewLimit[] {
        const since = Date.now() - historyDays() * 24 * 3600_000;
        const out: ViewLimit[] = [];
        for (const s of this.scanner.all()) {
            if (s.mtimeMs < since) continue;
            let group: ViewLimit | undefined;
            for (const l of s.limits) {
                if (l.hitAt < since) continue;
                // Trying again before the reset hits the same limit again: one entry, with how it finally went on.
                if (group && l.resetsAt !== null && l.resetsAt === group.resetsAt) {
                    const v = toView(s, l);
                    group = { ...v, hitAt: group.hitAt, hits: group.hits + 1 };
                    out[out.length - 1] = group;
                    continue;
                }
                group = toView(s, l);
                out.push(group);
            }
        }
        return out.sort((a, b) => b.hitAt - a.hitAt);
    }

    usage() {
        const buckets = new Map<number, Tokens>();
        for (const f of this.scanner.all()) {
            for (const [k, t] of Object.entries(tokensOf(f))) {
                const b = Number(k);
                const cur = buckets.get(b);
                if (cur) for (let i = 0; i < cur.length; i++) cur[i] += t[i];
                else buckets.set(b, [...t] as Tokens);
            }
        }
        const days: { start: number; tokens: Tokens }[] = [];
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        for (let i = 6; i >= 0; i--) {
            const d = new Date(midnight);
            d.setDate(midnight.getDate() - i);
            const end = new Date(d);
            end.setDate(d.getDate() + 1);
            days.push({ start: d.getTime(), tokens: sumTokens(buckets, d.getTime(), end.getTime()) });
        }
        // What a reply costs in the conversation used most recently: the average of its last few replies.
        let latest: SessionFile | undefined;
        for (const f of this.scanner.all()) {
            const at = f.recent[f.recent.length - 1]?.at ?? 0;
            if (at > (latest?.recent[latest.recent.length - 1]?.at ?? 0)) latest = f;
        }
        const replyCost = latest && latest.recent.length > 0 ? latest.recent.reduce((a, r) => a + r.cost, 0) / latest.recent.length : null;
        const snap = readUsage();
        const stops = activeStops(this.scanner.all(), Date.now());
        return {
            snapshot: snap
                ? {
                      fetchedAt: snap.fetchedAt,
                      plan: snap.plan,
                      fiveHour: windowView(snap.fiveHour, 5 * HOUR, HOUR, snap.fetchedAt, buckets, replyCost, stops.fiveHour),
                      weekly: windowView(snap.weekly, 7 * DAY, DAY, snap.fetchedAt, buckets, replyCost, stops.weekly),
                      modelWeekly: snap.modelWeekly.map((w) => windowView(w, 7 * DAY, DAY, snap.fetchedAt, buckets, replyCost)),
                      weeklyBreakdown: snap.weeklyBreakdown,
                      credits: snap.credits,
                  }
                : null,
            days,
            // The latest Claude Code reply on this PC: when the session-file figures last changed.
            lastReplyAt: Math.max(0, ...this.scanner.all().map((f) => f.lastAt || 0)),
            // The conversations used in the last day, with when their cache expires.
            caches: cacheStates(this.scanner.all(), Date.now(), DAY, os.homedir()),
            // /usage's tips and sign-in warning, from the dashboard's last background run.
            report: readUsageReport(this.ctx.globalStorageUri.fsPath),
            // Where the tokens went: the 7 days together, and each day.
            spend: {
                week: spendByKind(this.scanner.all(), days[0].start, Date.now()),
                days: days.map((d) => spendByKind(this.scanner.all(), d.start, d.start + DAY)),
                // The sessions used in these 7 days, each with its own breakdown.
                sessions: spendBySession(this.scanner.all(), days[0].start, Date.now(), days.map((d) => d.start), DAY, os.homedir()),
            },
        };
    }

    state() {
        const c = config();
        return {
            usage: this.usage(),
            paused: this.paused(),
            history: this.history(),
            historyDays: historyDays(),
            scanning: { ...this.scanner.progress, nextSweepAt: this.scanner.nextSweepAt },
            refresh: this.refresher
                ? { running: this.refresher.running, lastRunAt: this.refresher.lastRunAt, error: this.refresher.lastError }
                : null,
            settings: {
                autoContinue: readAutoContinue(),
                settingsPath: settingsPath(),
                hook: { ...hookStatus(), logExists: fs.existsSync(hookLogPath()) },
                remindAtReset: c.get<boolean>('remindAtReset', true),
                refreshUsageMinutes: c.get<number>('refreshUsageMinutes', 5),
                limitAlerts: c.get<boolean>('limitAlerts', true),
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

    post(): void {
        void this.view?.webview.postMessage({ type: 'state', state: this.state() });
    }

    resolve(view: vscode.WebviewView): void {
        this.view = view;
        const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
        view.webview.options = { enableScripts: true, localResourceRoots: [media] };
        const nonce = [...Array(24)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
        const css = view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'dashboard.css'));
        const js = view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'dashboard.js'));
        view.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
        view.webview.onDidReceiveMessage((m) => this.onMessage(m));
        view.onDidChangeVisibility(() => view.visible && this.post());
        view.onDidDispose(() => (this.view = undefined));
    }

    private async onMessage(m: any): Promise<void> {
        switch (m?.type) {
            case 'ready':
                this.post();
                break;
            case 'continue':
            case 'open': {
                const l = this.find(m.id);
                if (l) await this.openSession(l, m.type === 'continue');
                break;
            }
            case 'dismiss': {
                const d = this.ctx.globalState.get<string[]>('dismissed', []);
                if (!d.includes(m.id)) await this.ctx.globalState.update('dismissed', [...d, m.id].slice(-500));
                this.refresh();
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
                if (['remindAtReset', 'reminderDelaySeconds', 'continueMessage', 'refreshUsageMinutes', 'limitAlerts'].includes(m.key)) {
                    await config().update(m.key, m.value, vscode.ConfigurationTarget.Global);
                }
                break;
            case 'rescan':
                this.scanner.rescan();
                break;
            case 'openSettingsFile':
                await vscode.window.showTextDocument(vscode.Uri.file(settingsPath()));
                break;
        }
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
                            `• Add a StopFailure hook that runs Headroom's script (${hookScriptPath()}). This does the same in the VS Code panel.\n\n` +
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

    private find(id: string): ViewLimit | undefined {
        for (const s of this.scanner.all()) {
            const l = s.limits.find((x) => x.id === id);
            if (l) return toView(s, l);
        }
        return undefined;
    }

    // Claude Code only types a prompt into the session's input; it never sends one for another extension. If the
    // session is already open in a panel, Claude Code brings that panel forward and leaves its input alone.
    async openSession(l: ViewLimit, withMessage: boolean): Promise<void> {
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

    private updateStatus(): void {
        this.updateCacheStatus();
        this.checkLimitAlerts();
        const paused = this.paused();
        if (paused.length === 0) {
            this.status.hide();
            return;
        }
        const now = Date.now();
        const upcoming = paused.filter((p) => p.resetsAt !== null && p.resetsAt > now);
        const n = paused.length;
        if (upcoming.length > 0) {
            const next = upcoming[0];
            this.status.text = `$(watch) Claude ${formatLeft(next.resetsAt! - now)}`;
            this.status.tooltip = `${next.limitLabel} resets at ${new Date(next.resetsAt!).toLocaleString()}.\n${n} session${n > 1 ? 's' : ''} waiting. Click to open Headroom.`;
        } else {
            this.status.text = '$(debug-continue) Claude: ready to continue';
            this.status.tooltip = `The limit has reset. ${n} session${n > 1 ? 's haven\'t' : ' hasn\'t'} continued yet. Click to open Headroom.`;
        }
        this.status.show();
    }

    // A conversation whose cache expires within 10 minutes: the next message after that reloads its whole context.
    private updateCacheStatus(): void {
        const now = Date.now();
        const soon = cacheStates(this.scanner.all(), now, DAY, os.homedir())
            .filter((c) => c.expiresAt > now && c.expiresAt - now <= CACHE_WARN_MS)
            .sort((a, b) => a.expiresAt - b.expiresAt)[0];
        if (!soon) {
            this.cacheStatus.hide();
            return;
        }
        const left = Math.max(1, Math.round((soon.expiresAt - now) / 60_000));
        this.cacheStatus.text = `$(history) Cache ${left}m`;
        this.cacheStatus.tooltip =
            `"${soon.title}" (${soon.project}): its cache expires at about ${new Date(soon.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.\n` +
            `A message after that writes its whole context again, about ${Math.round(soon.context / 1000)}K tokens. Click to open Headroom.`;
        this.cacheStatus.show();
    }

    private reminded(id: string): boolean {
        return fs.existsSync(path.join(this.remindedDir, encodeURIComponent(id)));
    }

    // Only one VS Code window shows a reminder: the first to create its marker file.
    // Limit alerts, once per limit window and kind, in one window only: at 75% and 90% of the 5-hour or weekly limit
    // (the percentage Anthropic reports, not the estimate), and when the projection runs it out within 30 minutes.
    private checkLimitAlerts(): void {
        if (!config().get<boolean>('limitAlerts', true)) return;
        const snap = this.usage().snapshot;
        if (!snap) return;
        const now = Date.now();
        for (const w of [snap.fiveHour, snap.weekly, ...snap.modelWeekly]) {
            // A limit already reached needs no alert: Claude Code has said so in the session.
            if (!w || w.hasReset || w.resetsAt === null || w.reachedAt !== null) continue;
            const name = w.label.charAt(0).toLowerCase() + w.label.slice(1);
            const resets = `resets ${new Date(w.resetsAt).toLocaleString(undefined, { weekday: w.label.startsWith('5-hour') ? undefined : 'short', hour: 'numeric', minute: '2-digit' })}`;
            // Each /usage check gives the reset time with different milliseconds: the minute names the window.
            const windowKey = Math.round(w.resetsAt / 60_000);
            let alert: [string, string] | null = null;
            if (w.percent >= 90) alert = ['90', `Your Claude ${name} is ${w.percent}% used: almost at the limit. It ${resets}.`];
            else if (w.percent >= 75) alert = ['75', `Your Claude ${name} is ${w.percent}% used. It ${resets}.`];
            if (alert) this.alertOnce(`${w.label}:${windowKey}:${alert[0]}`, alert[1]);
            if (w.runsOutAt !== null && w.runsOutAt - now <= 30 * 60_000 && w.runsOutAt > now) {
                const at = new Date(w.runsOutAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
                this.alertOnce(`${w.label}:${windowKey}:runout`, `At your current pace, your Claude ${name} runs out at about ${at}, before it ${resets}.`);
            }
        }
    }

    private alertOnce(key: string, message: string): void {
        if (!this.claim(`alert:${key}`)) return;
        void vscode.window.showWarningMessage(message, 'Open Dashboard', 'Turn Off Alerts').then(async (pick) => {
            if (pick === 'Open Dashboard') await vscode.commands.executeCommand('headroom.show');
            else if (pick === 'Turn Off Alerts') await config().update('limitAlerts', false, vscode.ConfigurationTarget.Global);
        });
    }

    private claim(id: string): boolean {
        try {
            fs.closeSync(fs.openSync(path.join(this.remindedDir, encodeURIComponent(id)), 'wx'));
            return true;
        } catch {
            return false;
        }
    }

    scheduleReminders(): void {
        const paused = new Map(this.paused().map((p) => [p.id, p]));
        for (const [id, t] of this.timers) {
            if (!paused.has(id)) {
                clearTimeout(t);
                this.timers.delete(id);
            }
        }
        if (!config().get<boolean>('remindAtReset', true)) {
            for (const t of this.timers.values()) clearTimeout(t);
            this.timers.clear();
            return;
        }
        const delay = Math.max(0, config().get<number>('reminderDelaySeconds', 120)) * 1000;
        for (const p of paused.values()) {
            if (p.resetsAt === null || this.timers.has(p.id) || this.reminded(p.id)) continue;
            const due = p.resetsAt + delay + (p.inThisWindow ? 0 : OTHER_WINDOW_DELAY_MS);
            const wait = Math.min(Math.max(0, due - Date.now()), 2_000_000_000);
            this.timers.set(
                p.id,
                setTimeout(() => {
                    this.timers.delete(p.id);
                    if (Date.now() < due) {
                        this.scheduleReminders(); // a wait longer than a timer can hold
                        return;
                    }
                    void this.remind(p.id);
                }, wait),
            );
        }
    }

    private async remind(id: string): Promise<void> {
        const p = this.paused().find((x) => x.id === id);
        if (!p || !config().get<boolean>('remindAtReset', true) || !this.claim(id)) return;
        const pick = await vscode.window.showInformationMessage(
            `Your Claude ${p.limitLabel.toLowerCase()} has reset, but "${p.title}" (${p.project}) hasn't continued yet.`,
            'Continue',
            'Dismiss',
        );
        if (pick === 'Continue') await this.openSession(p, true);
        else if (pick === 'Dismiss') await this.onMessage({ type: 'dismiss', id });
    }
}

export function activate(ctx: vscode.ExtensionContext): void {
    const scanner = new Scanner(
        () => ctx.globalState.get('scanCache'),
        (data) => void ctx.globalState.update('scanCache', data),
    );
    const dashboard = new Dashboard(ctx, scanner);

    // A new limit stop: fetch the figures now rather than at the next 15-minute check.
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
    scanner.on('progress', () => dashboard.post());
    // Every minute: if the plan-limit figures are too old, have Claude Code fetch them again.
    const refresher = new UsageRefresher(ctx.globalStorageUri.fsPath, () => dashboard.post());
    dashboard.refresher = refresher;
    const checkUsage = () => refresher.maybeRun(readUsage()?.fetchedAt ?? null, Math.max(0, ...scanner.all().map((f) => f.lastAt || 0)));
    scanner.on('swept', () => {
        dashboard.post();
        checkUsage();
    });

    ctx.subscriptions.push(
        vscode.window.registerWebviewViewProvider('headroom.view', { resolveWebviewView: (v) => dashboard.resolve(v) }),
        vscode.commands.registerCommand('headroom.show', () => vscode.commands.executeCommand('headroom.view.focus')),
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
            // The settings file isn't plain JSON, or the folder can't be written: the Settings tab shows the state.
        }
        dashboard.post();
    }, 3000);

    scanner.start();
    checkUsage();
    dashboard.refresh();
}

export function deactivate(): void {}
