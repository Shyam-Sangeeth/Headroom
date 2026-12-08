// The Limits tab's lists and the status bar's countdown, from the scanner's limit records. Doesn't import vscode,
// so the tests can run it: whether a session belongs to this window comes in as a function.
import * as path from 'path';
import { LimitEvent, SessionFile } from './scanner';
import { DAY } from './usageMath';

// A session counts as waiting for a reset only for a while after the limit: older ones were left on purpose.
export const PAUSED_WINDOW_MS = 8 * DAY;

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
    account: string | null;     // the account's name when the session is on one the panel doesn't use now
    accountId: string | null;   // and its id
    // Opening it means switching the panel back to that account first: the chat is in that account's own folder, not
    // a shared one (set by the extension for the paused list).
    needsSwitch?: boolean;
}

// Whether a session's folder is open in this VS Code window.
export type InWindow = (cwd: string | null) => boolean;

export function limitLabel(l: LimitEvent): string {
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

export function samePath(a: string, b: string): boolean {
    const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

export function toView(s: SessionFile, l: LimitEvent, inWindow: InWindow): ViewLimit {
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
        inThisWindow: inWindow(l.cwd),
        hits: 1,
        account: s.account ?? null,
        accountId: s.accountId ?? null,
    };
}

// Paused sessions: each session's last limit, if nobody has continued since and it isn't old or dismissed. The
// next reset comes first.
export function pausedLimits(files: SessionFile[], dismissed: Set<string>, now: number, inWindow: InWindow): ViewLimit[] {
    const out: ViewLimit[] = [];
    for (const s of files) {
        const l = s.limits[s.limits.length - 1];
        if (!l || l.outcome !== 'waiting' || dismissed.has(l.id) || now - l.hitAt > PAUSED_WINDOW_MS) continue;
        out.push(toView(s, l, inWindow));
    }
    return out.sort((a, b) => (a.resetsAt ?? Infinity) - (b.resetsAt ?? Infinity));
}

// The limits hit since `since`, newest first.
export function limitHistory(files: SessionFile[], since: number, inWindow: InWindow): ViewLimit[] {
    const out: ViewLimit[] = [];
    for (const s of files) {
        if (s.mtimeMs < since) continue;
        let group: ViewLimit | undefined;
        for (const l of s.limits) {
            if (l.hitAt < since) continue;
            // Trying again before the reset hits the same limit again: one entry, with how it finally went on.
            if (group && l.resetsAt !== null && l.resetsAt === group.resetsAt) {
                group = { ...toView(s, l, inWindow), hitAt: group.hitAt, hits: group.hits + 1 };
                out[out.length - 1] = group;
                continue;
            }
            group = toView(s, l, inWindow);
            out.push(group);
        }
    }
    return out.sort((a, b) => b.hitAt - a.hitAt);
}

export function findLimit(files: SessionFile[], id: string, inWindow: InWindow): ViewLimit | undefined {
    for (const s of files) {
        const l = s.limits.find((x) => x.id === id);
        if (l) return toView(s, l, inWindow);
    }
    return undefined;
}

export function formatLeft(ms: number): string {
    const m = Math.max(0, Math.ceil(ms / 60_000));
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
}

// The status bar item for paused sessions (from pausedLimits): a countdown to the next reset, or "ready to
// continue" once every reset has passed. Null when nothing is paused.
export function pausedStatus(paused: ViewLimit[], now: number): { text: string; tooltip: string } | null {
    if (paused.length === 0) return null;
    const n = paused.length;
    const next = paused.find((p) => p.resetsAt !== null && p.resetsAt > now);
    if (next) {
        return {
            text: `$(watch) Claude ${formatLeft(next.resetsAt! - now)}`,
            tooltip: `${next.limitLabel} resets at ${new Date(next.resetsAt!).toLocaleString()}.\n${n} session${n > 1 ? 's' : ''} waiting. Click to open Headroom.`,
        };
    }
    return {
        text: '$(debug-continue) Claude: ready to continue',
        tooltip: `The limit has reset. ${n} session${n > 1 ? 's haven\'t' : ' hasn\'t'} continued yet. Click to open Headroom.`,
    };
}

// A chat whose turn is open but whose file hasn't changed for this long isn't running: VS Code closed or crashed
// mid-turn. Long enough for a slow tool, such as a build, that writes nothing while it runs.
export const RUNNING_QUIET_MS = 10 * 60_000;

export interface RunningChat {
    sessionId: string;
    title: string;
    project: string;
    account: string | null;     // the account, when it isn't the active one (see SessionFile.account)
}

// The chats Claude is working in now, on any account in `files`: mid-turn, and written to in the last 10 minutes.
// Newest first.
export function runningChats(files: SessionFile[], now: number): RunningChat[] {
    return files
        .filter((s) => s.kind === 'session' && s.turnOpen === true && now - s.mtimeMs <= RUNNING_QUIET_MS)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .map((s) => {
            const title = s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session';
            return {
                sessionId: s.sessionId,
                title: title.length > 90 ? title.slice(0, 89) + '…' : title,
                project: path.basename(s.cwd ?? path.dirname(s.file)),
                account: s.account ?? null,
            };
        });
}

// Why the account can't be switched now.
export function switchBlockedText(running: (Pick<RunningChat, 'title' | 'project'> & { account?: string | null })[]): string {
    const name = (r: (typeof running)[number]) => `"${r.title}" (${r.project}${r.account ? `, on ${r.account}` : ''})`;
    if (running.length === 1) return `Claude is still working in ${name(running[0])}. Switch accounts once it has finished.`;
    return `Claude is still working in ${running.length} chats: ${running.map(name).join(', ')}. Switch accounts once they have finished.`;
}

// A reminder is only for a reset this recent (counting from when it was due). An older one, such as a stop from days
// before Headroom was installed, stays in the Limits tab without a notification.
export const REMIND_LATE_MS = 30 * 60_000;

type Named = Pick<ViewLimit, 'title' | 'project' | 'limitLabel'> & { account?: string | null };

// A session by name: "Fix it" (proj), and the account when it's on one the panel doesn't use now.
function named(p: Named): string {
    return `"${p.title}" (${p.project}${p.account ? `, on ${p.account}` : ''})`;
}

// "A", "B" and "C", or the first three and how many more.
function nameList(items: Named[]): string {
    const names = items.map(named);
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// The reset reminder's text: one session by name, or several in one notification.
export function reminderText(due: Named[]): string {
    if (due.length === 1) {
        const p = due[0];
        return `Your Claude ${p.limitLabel.toLowerCase()} has reset, but ${named(p)} hasn't continued yet.`;
    }
    return `Your Claude usage limits have reset, but ${due.length} sessions haven't continued yet: ${nameList(due)}.`;
}

// A session that went on before its reset didn't wait for it (another model, extra usage): no "continued" notice.
// The slack allows for the PC's clock being a little behind Anthropic's.
const RESET_SLACK_MS = 60_000;

// Sessions a limit stopped that went on by themselves after the reset (Headroom's hook in the panel, or Claude Code's
// own setting in the terminal) in the last 30 minutes, for the "continued" notification. Oldest first.
export function autoContinued(files: SessionFile[], now: number, inWindow: InWindow): ViewLimit[] {
    const out: ViewLimit[] = [];
    for (const s of files) {
        if (now - s.mtimeMs > REMIND_LATE_MS) continue; // going on writes to the file
        for (const l of s.limits) {
            if (l.outcome !== 'automatic' || l.continuedAt === null || l.resetsAt === null) continue;
            if (l.continuedAt < l.resetsAt - RESET_SLACK_MS || now - l.continuedAt > REMIND_LATE_MS) continue;
            out.push(toView(s, l, inWindow));
        }
    }
    return out.sort((a, b) => a.continuedAt! - b.continuedAt!);
}

// When to tell about a continued session: at once, or a little later for a session from another folder, so the
// window that has that folder open shows it.
export function continuedDueAt(p: Pick<ViewLimit, 'continuedAt' | 'inThisWindow'>): number {
    return (p.continuedAt ?? 0) + (p.inThisWindow ? 0 : OTHER_WINDOW_DELAY_MS);
}

// The "continued" notification's text: one session by name, or several in one notification.
export function continuedText(list: Named[]): string {
    if (list.length === 1) {
        const p = list[0];
        return `Your Claude ${p.limitLabel.toLowerCase()} has reset, and ${named(p)} continued by itself.`;
    }
    return `Your Claude usage limits have reset, and ${list.length} sessions continued by themselves: ${nameList(list)}.`;
}

// A reminder for a session from another folder waits this long, so the window that has that folder open gets it.
export const OTHER_WINDOW_DELAY_MS = 15_000;

// When a paused session's reminder is due: its reset plus the set delay, later for a session from another folder.
export function reminderDueAt(p: Pick<ViewLimit, 'resetsAt' | 'inThisWindow'>, delayMs: number): number | null {
    if (p.resetsAt === null) return null;
    return p.resetsAt + delayMs + (p.inThisWindow ? 0 : OTHER_WINDOW_DELAY_MS);
}

// Whether a reminder due at `due` should still show at `now`: once due, and not long past.
export function reminderDueNow(due: number | null, now: number): boolean {
    return due !== null && now >= due && now - due <= REMIND_LATE_MS;
}
