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
