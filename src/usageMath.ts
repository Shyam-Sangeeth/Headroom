import * as path from 'path';
import { BUCKET_MS, costOf, KIND_BUCKET_MS, kindsOf, LimitEvent, NO_TOKENS, SessionFile, Tokens } from './scanner';
import { LimitWindow } from './claudeUsage';

// The arithmetic behind the Usage tab's estimates, apart from VS Code so tools/usage-test.js can run it.

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

// "Used" tokens for the dashboard: input, output and cache writes. Cache reads are listed apart: they are most of
// the count (a long session re-reads its whole context on every reply) but cost far less.
export function used(t: Tokens): number {
    return t[0] + t[1] + t[2];
}

export function sumTokens(buckets: Map<number, Tokens>, from: number, to: number): Tokens {
    const out = NO_TOKENS();
    for (const [b, t] of buckets) {
        // A 10-minute bucket counts when it overlaps the range.
        if (b + BUCKET_MS > from && b < to) for (let i = 0; i < out.length; i++) out[i] += t[i];
    }
    return out;
}

export interface WindowView extends LimitWindow {
    hasReset: boolean;          // the reset time has passed since Claude Code saved the figure
    tokens: Tokens;             // used in the window so far
    // Estimates, null when there isn't enough use to go on (under 3% of the limit, or nothing to measure):
    leftAtPace: number | null;  // tokens left, at this window's tokens per percent
    lastsUntilReset: boolean;   // at the recent pace, the limit lasts until it resets
    runsOutAt: number | null;   // when it runs out at the recent pace, if that comes before the reset (ms)
    repliesLeft: number | null; // replies left, at what the current conversation's recent replies cost
    // For the chart: the window's start and end, % used over time (estimated from token costs, matched to the
    // reported percentage), and the line ahead at the recent pace: to 100% when it runs out first, else to the reset.
    start: number;
    end: number;
    curve: [number, number][] | null;
    projection: [[number, number], [number, number]] | null;
    // When a limit stop in the session files shows the limit is used up (ms), else null. Then percent is 100.
    reachedAt: number | null;
}

// Names a limit window for its alerts, so each alert shows once per window. Each /usage check gives the same reset
// time with different milliseconds (up to about half a second either side), and resets fall on whole minutes, so
// the nearest minute names the window.
export function limitWindowKey(resetsAt: number): number {
    return Math.round(resetsAt / 60_000);
}

// A usage-limit stop from the session files: when it happened and when the limit resets.
export interface LimitStop {
    hitAt: number;
    resetsAt: number;
}

// The window as the figures show it, unless a limit stop says it's used up. Claude Code saves the figures only
// when it checks (every 15 to 30 minutes), but writes the stop to the session file at once. Until the reset, the
// stop wins: the window shows 100% used, and the chart's line steps up to 100% at the stop. The figures still draw
// the line before it when they're from the same window (the same reset time).
export function windowView(
    w: LimitWindow | null,
    length: number,
    rateMs: number,
    fetchedAt: number,
    buckets: Map<number, Tokens>,
    replyCost: number | null,
    stop: LimitStop | null = null,
): WindowView | null {
    const now = Date.now();
    if (!w || !stop || stop.resetsAt <= now) return figuresView(w, length, rateMs, fetchedAt, buckets, replyCost);
    const sameWindow = w.resetsAt !== null && Math.abs(w.resetsAt - stop.resetsAt) < 5 * 60_000;
    const view = figuresView(sameWindow ? w : { ...w, percent: 0, precise: 0, resetsAt: stop.resetsAt }, length, rateMs, fetchedAt, buckets, replyCost)!;
    return {
        ...view,
        percent: 100,
        precise: 100,
        resetsAt: stop.resetsAt,
        hasReset: false,
        start: stop.resetsAt - length,
        end: stop.resetsAt,
        leftAtPace: null,
        lastsUntilReset: false,
        runsOutAt: null,
        repliesLeft: null,
        projection: null,
        curve: view.curve ? [...view.curve.filter(([t]) => t < stop.hitAt), [stop.hitAt, 100], [now, 100]] : null,
        reachedAt: stop.hitAt,
    };
}

// How the window's figures are turned into estimates. The cost of the window's use when Claude Code saved the
// percentage gives the cost of 1% of the limit; what was used since then comes off what's left.
//  - Time: what's left, at the cost per hour of the last `rateMs` (an hour for the 5-hour limit, a day for the week).
//  - Replies: what's left, over what a reply in the current conversation costs now (its last few replies). A long
//    conversation re-reads its whole context on every reply, so it fits fewer replies.
function figuresView(
    w: LimitWindow | null,
    length: number,
    rateMs: number,
    fetchedAt: number,
    buckets: Map<number, Tokens>,
    replyCost: number | null,
): WindowView | null {
    if (!w) return null;
    const now = Date.now();
    const hasReset = w.resetsAt !== null && w.resetsAt <= now;
    const start = w.resetsAt !== null ? w.resetsAt - length : now - length;
    const tokens = hasReset ? NO_TOKENS() : sumTokens(buckets, start, now);
    const view: WindowView = {
        ...w,
        percent: hasReset ? 0 : w.percent,
        precise: hasReset ? 0 : w.precise,
        hasReset,
        tokens,
        leftAtPace: null,
        lastsUntilReset: false,
        runsOutAt: null,
        repliesLeft: null,
        start,
        end: w.resetsAt ?? start + length,
        curve: null,
        projection: null,
        reachedAt: null,
    };
    // The precise figure (9.1 where /usage shows 10) gives the better pace.
    const p = w.precise ?? w.percent;
    if (hasReset || p < 3 || p >= 100) return view;
    // The window's use when Claude Code saved the percentage gives the cost (and the tokens) of 1% of the limit.
    const atFetch = sumTokens(buckets, start, fetchedAt);
    const costPerPercent = costOf(atFetch) / p;
    if (costPerPercent <= 0) return view;
    const tokensPerPercent = used(atFetch) / p;

    // % used over time: points every 10 minutes for the 5-hour window, every hour for the week. Its last point is
    // "now", and every estimate below starts from it, so the chart and the text always agree.
    const step = length <= 6 * HOUR ? BUCKET_MS : HOUR;
    const keys = [...buckets.keys()].filter((b) => b + BUCKET_MS > start && b < now).sort((a, b) => a - b);
    const curve: [number, number][] = [[start, 0]];
    let cum = 0;
    let i = 0;
    for (let t = start + step; t < now; t += step) {
        while (i < keys.length && keys[i] < t) cum += costOf(buckets.get(keys[i++])!);
        curve.push([t, Math.min(100, cum / costPerPercent)]);
    }
    while (i < keys.length) cum += costOf(buckets.get(keys[i++])!);
    const nowPct = Math.min(100, cum / costPerPercent);
    curve.push([now, nowPct]);
    view.curve = curve;

    const left = 100 - nowPct;
    view.leftAtPace = tokensPerPercent > 0 ? left * tokensPerPercent : null;
    if (replyCost && replyCost > 0) view.repliesLeft = (left * costPerPercent) / replyCost;
    const recentCost = costOf(sumTokens(buckets, now - rateMs, now));
    const slope = recentCost / rateMs / costPerPercent; // % per ms
    const outAt = slope > 0 ? now + left / slope : Infinity;
    if (outAt < view.end) {
        view.runsOutAt = outAt;
        view.projection = [[now, nowPct], [outAt, 100]];
    } else {
        view.lastsUntilReset = true;
        view.projection = [[now, nowPct], [view.end, Math.min(100, nowPct + slope * (view.end - now))]];
    }
    return view;
}

// The latest limit stop of each kind that is still in force: its reset is ahead, and its session hasn't gone on
// since (a session that goes on before the reset is using credits, so the limit isn't stopping it).
export function activeStops(files: SessionFile[], now: number): { fiveHour: LimitStop | null; weekly: LimitStop | null } {
    let fiveHour: LimitEvent | null = null;
    let weekly: LimitEvent | null = null;
    for (const f of files) {
        for (const l of f.limits) {
            if (l.limitType === 'five_hour') {
                if (!fiveHour || l.hitAt > fiveHour.hitAt) fiveHour = l;
            } else if (l.limitType === 'seven_day' || l.limitType === 'seven_day_overage_included') {
                if (!weekly || l.hitAt > weekly.hitAt) weekly = l;
            }
        }
    }
    const inForce = (l: LimitEvent | null): LimitStop | null =>
        l && l.resetsAt !== null && l.resetsAt > now && l.outcome === 'waiting' ? { hitAt: l.hitAt, resetsAt: l.resetsAt } : null;
    return { fiveHour: inForce(fiveHour), weekly: inForce(weekly) };
}

export interface KindSpend {
    key: string;                // prompt, reply, shell, read, edit, web, skills, mcp, agent, tools
    used: number;               // input, output and cache writes
    cacheReads: number;
    items: { name: string; used: number }[]; // for skills, MCP servers and other tools: each one, largest first
}

// Groups a kind (see kindOfTool) for the chart, and names the item inside the group where there is one.
function groupOf(kind: string): [string, string | null] {
    const i = kind.indexOf(':');
    if (i === -1) return [kind, null];
    const prefix = kind.slice(0, i);
    return [prefix === 'skill' ? 'skills' : prefix === 'mcp' ? 'mcp' : 'tools', kind.slice(i + 1)];
}

// Tokens per kind of work between `from` and `to`, largest first.
export function spendByKind(files: SessionFile[], from: number, to: number): KindSpend[] {
    const groups = new Map<string, { used: number; cacheReads: number; items: Map<string, number> }>();
    for (const f of files) {
        for (const [h, ks] of Object.entries(kindsOf(f))) {
            const hour = Number(h);
            if (hour + KIND_BUCKET_MS <= from || hour >= to) continue;
            for (const [kind, t] of Object.entries(ks)) {
                const [key, item] = groupOf(kind);
                let g = groups.get(key);
                if (!g) groups.set(key, (g = { used: 0, cacheReads: 0, items: new Map() }));
                g.used += used(t);
                g.cacheReads += t[3];
                if (item !== null) g.items.set(item, (g.items.get(item) ?? 0) + used(t));
            }
        }
    }
    return [...groups.entries()]
        .map(([key, g]) => ({
            key,
            used: g.used,
            cacheReads: g.cacheReads,
            items: [...g.items.entries()].map(([name, u]) => ({ name, used: u })).sort((a, b) => b.used - a.used),
        }))
        .filter((g) => g.used > 0)
        .sort((a, b) => b.used - a.used);
}

export interface SessionSpend {
    id: string;
    title: string;
    project: string;
    lastAt: number;
    week: KindSpend[];          // the period's kinds, as spendByKind
    days: KindSpend[][];        // each day's, in the order of `days`
}

function samePath(a: string, b: string): boolean {
    const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

// Where each session's tokens went, for the sessions used since `from`. A session's subagents count toward it.
export function spendBySession(files: SessionFile[], from: number, now: number, dayStarts: number[], dayMs: number, home: string): SessionSpend[] {
    const out: SessionSpend[] = [];
    for (const s of files) {
        if (s.kind !== 'session' || (s.lastAt || 0) < from) continue;
        const group = files.filter((f) => f.sessionId === s.sessionId);
        const lastAt = Math.max(...group.map((f) => f.lastAt || 0));
        out.push({
            id: s.sessionId,
            title: s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session',
            project: projectOf(group, home),
            lastAt,
            week: spendByKind(group, from, now),
            days: dayStarts.map((d) => spendByKind(group, d, d + dayMs)),
        });
    }
    return out.sort((a, b) => b.lastAt - a.lastAt);
}

// A session's project: the folder most of its replies (its subagents' included) ran in.
export function projectOf(group: SessionFile[], home: string): string {
    const counts = new Map<string, [number, string]>();
    for (const f of group) {
        for (const [key, [n, folder]] of Object.entries(f.cwds ?? {})) {
            const c = counts.get(key) ?? [0, folder];
            c[0] += n;
            counts.set(key, c);
        }
    }
    let best: [number, string] | undefined;
    for (const c of counts.values()) if (!best || c[0] > best[0]) best = c;
    if (!best) return 'Unknown folder';
    return samePath(best[1], home) ? 'Home folder' : path.basename(best[1]);
}

export interface CacheState {
    id: string;
    title: string;
    project: string;
    lastAt: number;             // the conversation's latest request
    context: number;            // what that request sent: the tokens a reload writes again
    ttlMs: number;              // how long the cache lives without use
    expiresAt: number;
}

// The conversations used in the last `withinMs`, with when their cache expires. Anthropic keeps a conversation's
// cached context for its lifetime (an hour for Claude Code's sessions here) after the last request that used it; the
// next message after that writes the whole context again, which "Where tokens went" counts as a reload.
export function cacheStates(files: SessionFile[], now: number, withinMs: number, home: string): CacheState[] {
    const out: CacheState[] = [];
    for (const s of files) {
        if (s.kind !== 'session' || !s.mainAt || now - s.mainAt > withinMs) continue;
        const group = files.filter((f) => f.sessionId === s.sessionId);
        out.push({
            id: s.sessionId,
            title: s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session',
            project: projectOf(group, home),
            lastAt: s.mainAt,
            context: s.context,
            ttlMs: s.cacheTtlMs || 3600_000,
            expiresAt: s.mainAt + (s.cacheTtlMs || 3600_000),
        });
    }
    return out.sort((a, b) => b.expiresAt - a.expiresAt);
}
