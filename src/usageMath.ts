import * as path from 'path';
import { BUCKET_MS, costOf, KIND_BUCKET_MS, kindsOf, LimitEvent, ModelTokens, modelsOf, NO_TOKENS, SessionFile, Tokens } from './scanner';
import { contextWindowOf, dollars, modelKey, modelName, priceOf } from './prices';
import { LimitWindow, UsageSnapshot } from './claudeUsage';

// The arithmetic behind the Usage tab's estimates, apart from VS Code so tools/real-check.js and the tests can run it.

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
        if (b + BUCKET_MS > from && b < to) for (let i = 0; i < out.length; i++) out[i] += t[i] ?? 0;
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
    // The weekly limit only, with 2 or more past weeks on disk: where it ends up if the rest of the week goes like
    // the same days and hours of past weeks. Then the time estimates above come from its typical week, and there is
    // no projection.
    forecast: Forecast | null;
    // None of the window's use is in this PC's session files (the account was used on another device, or before it was
    // added here): no chart or estimates can be worked out, and the panel says so instead of leaving a gap.
    noLocalUse: boolean;
    // The weekly limit only: when the forecast can start (2 weeks after the account's first chat here), while it can't
    // yet; null otherwise.
    forecastFrom: number | null;
    // The window was reset early at this time (liftedAt) and keeps its old reset time: the use and the estimates count
    // from here, not from the window's start, which would mix in the use from before the reset. Null otherwise.
    liftedFrom: number | null;
}

export const WEEK = 7 * DAY;

export interface Forecast {
    weeks: number;              // the past weeks it's based on (2 to 4)
    // % used from now to the reset, hourly, with the reset last: the quietest past week, the typical one (median),
    // the busiest. Not capped at 100.
    low: [number, number][];
    mid: [number, number][];
    high: [number, number][];
    midRunsOutAt: number | null;  // when the typical week reaches 100%, if before the reset
    highRunsOutAt: number | null; // when the busiest week would
    usualDays: number[];        // % of the limit on a usual Monday, Tuesday … Sunday (each weekday's median)
}

// When a path of [time, %] points first reaches 100%, between its points; null if it doesn't.
function crossing(path: [number, number][]): number | null {
    for (let i = 1; i < path.length; i++) {
        const [t0, p0] = path[i - 1];
        const [t1, p1] = path[i];
        if (p1 >= 100) return p0 >= 100 ? t0 : t0 + ((100 - p0) / (p1 - p0)) * (t1 - t0);
    }
    return null;
}

// The weekly forecast: for each of the last 4 weeks that the session files cover (from `dataFrom`), the cost of the
// same stretch of time as from now to the reset, a week, two weeks … earlier. The same weekday and hour, so a usual
// busy evening or quiet weekend counts where it falls. Cost becomes % with the window's own cost of 1%.
export function weeklyForecast(
    buckets: Map<number, Tokens>,
    now: number,
    end: number,
    nowPct: number,
    costPerPercent: number,
    dataFrom: number,
): Forecast | null {
    if (end <= now || costPerPercent <= 0) return null;
    const times: number[] = [];
    for (let t = now; t < end; t += HOUR) times.push(t);
    times.push(end);
    const paths: number[][] = [];
    for (let k = 1; k <= 4; k++) {
        const from = now - k * WEEK;
        if (from < dataFrom) break;
        // Cost per point: what was used between the previous point and this one, k weeks earlier.
        const step = new Array<number>(times.length).fill(0);
        for (const [b, t] of buckets) {
            const at = b + k * WEEK; // the bucket's time moved forward to this week
            if (at < now || at >= end) continue;
            const i = Math.min(times.length - 1, Math.floor((at - now) / HOUR) + 1);
            step[i] += costOf(t);
        }
        let cum = 0;
        paths.push(step.map((c) => nowPct + (cum += c) / costPerPercent));
    }
    if (paths.length < 2) return null;
    const pick = (i: number, which: 'low' | 'mid' | 'high'): number => {
        const v = paths.map((p) => p[i]).sort((a, b) => a - b);
        if (which === 'low') return v[0];
        if (which === 'high') return v[v.length - 1];
        return median(v);
    };
    const path = (which: 'low' | 'mid' | 'high'): [number, number][] => times.map((t, i) => [t, pick(i, which)]);
    const mid = path('mid');
    const high = path('high');
    const midOut = crossing(mid);
    const highOut = crossing(high);
    return {
        weeks: paths.length,
        low: path('low'),
        mid,
        high,
        midRunsOutAt: midOut !== null && midOut < end ? midOut : null,
        highRunsOutAt: highOut !== null && highOut < end ? highOut : null,
        usualDays: usualDays(buckets, now, dataFrom, costPerPercent, paths.length),
    };
}

// % of the limit used on a usual Monday … Sunday: each weekday's median over the last `weeks` weeks' whole local days
// that the session files cover. The median, like the typical week: one heavy week no longer lifts the bars above what
// the forecast's sentence says (found on 2026-12-08: the mean made Tue to Sat add up to 25% while the typical week
// added 12%).
function usualDays(buckets: Map<number, Tokens>, now: number, dataFrom: number, costPerPercent: number, weeks: number): number[] {
    const days: number[][] = Array.from({ length: 7 }, () => []);
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    for (let i = 1; i <= weeks * 7; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const start = d.getTime();
        if (start < dataFrom) break;
        const next = new Date(d);
        next.setDate(d.getDate() + 1);
        const wd = (d.getDay() + 6) % 7; // Monday first
        days[wd].push(costOf(sumTokens(buckets, start, next.getTime())) / costPerPercent);
    }
    return days.map(median);
}

function median(values: number[]): number {
    if (values.length === 0) return 0;
    const v = [...values].sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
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
    forecast = false,
    liftedFrom: number | null = null,
): WindowView | null {
    const now = Date.now();
    if (!w || !stop || stop.resetsAt <= now) return figuresView(w, length, rateMs, fetchedAt, buckets, replyCost, forecast, liftedFrom);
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
        forecast: null,
        forecastFrom: null,
        liftedFrom: null,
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
    forecast = false,
    liftedFrom: number | null = null,
): WindowView | null {
    if (!w) return null;
    const now = Date.now();
    const hasReset = w.resetsAt !== null && w.resetsAt <= now;
    const windowStart = w.resetsAt !== null ? w.resetsAt - length : now - length;
    // Reset early within this window: it counts from the reset.
    const lifted = liftedFrom !== null && liftedFrom > windowStart && liftedFrom <= now && !hasReset ? liftedFrom : null;
    const start = lifted ?? windowStart;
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
        forecast: null,
        noLocalUse: false,
        forecastFrom: null,
        liftedFrom: lifted,
    };
    // The precise figure (9.1 where /usage shows 10) gives the better pace.
    const p = w.precise ?? w.percent;
    if (hasReset || p < 3 || p >= 100) return view;
    // The window's use when Claude Code saved the percentage gives the cost (and the tokens) of 1% of the limit.
    const atFetch = sumTokens(buckets, start, fetchedAt);
    const costPerPercent = costOf(atFetch) / p;
    if (costPerPercent <= 0) {
        view.noLocalUse = true;
        return view;
    }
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
    // With 2 or more past weeks to go on, the usual week replaces the last day's pace: one busy evening no longer
    // projects running out, nor a quiet night plenty left.
    if (forecast && keys.length > 0) {
        let dataFrom = Infinity;
        for (const b of buckets.keys()) if (b < dataFrom) dataFrom = b;
        const f = weeklyForecast(buckets, now, view.end, nowPct, costPerPercent, dataFrom);
        if (f) {
            view.forecast = f;
            view.projection = null;
            view.runsOutAt = f.midRunsOutAt;
            view.lastsUntilReset = f.midRunsOutAt === null;
        } else if (dataFrom + 2 * WEEK > now) {
            view.forecastFrom = dataFrom + 2 * WEEK;
        }
    }
    return view;
}

// The account that wrote a file at time `t`: the last owner from before `t`, or `fallback` before the first one (a file
// written before Claude Code recorded owners, or in a folder only one account uses).
export function ownerAt(owners: [number, string][] | undefined, t: number, fallback: string | null): string | null {
    let owner = fallback;
    for (const [from, id] of owners ?? []) {
        if (from > t) break;
        owner = id;
    }
    return owner;
}

// The part of each file `account` wrote: its tokens, recent replies, unfinished reply and limit stops from while that
// account owned it. A subagent's file goes by its session's owners. With chats shared between accounts, this keeps
// each account's limits and estimates to its own replies. `fallback`: the owner of anything written before a file
// names one (the account whose folder the files really are in).
export function ownedBy(files: SessionFile[], account: string | null, fallback: string | null): SessionFile[] {
    if (account === null) return [];
    const sessionOwners = new Map<string, [number, string][]>();
    for (const f of files) if (f.kind === 'session' && f.owners) sessionOwners.set(f.sessionId, f.owners);
    const out: SessionFile[] = [];
    for (const f of files) {
        const owners = f.kind === 'session' ? f.owners : sessionOwners.get(f.sessionId);
        const ids = new Set((owners ?? []).map(([, id]) => id));
        if (owners?.[0]?.[0] !== undefined && owners[0][0] <= 1) {
            // Owned from the start: the fallback never applies.
        } else {
            ids.add(fallback ?? '');
        }
        if (!ids.has(account)) continue;
        if (ids.size === 1) {
            out.push(f);
            continue;
        }
        const mine = (t: number) => ownerAt(owners, t, fallback) === account;
        const tokens: Record<string, Tokens> = {};
        for (const [b, t] of Object.entries(f.tokens)) if (mine(Number(b))) tokens[b] = t;
        out.push({
            ...f,
            tokens,
            recent: f.recent.filter((r) => mine(r.at)),
            pending: f.pending && mine(f.pending.at) ? f.pending : null,
            limits: f.limits.filter((l) => (l.owner ?? ownerAt(owners, l.hitAt, fallback)) === account),
        });
    }
    return out;
}

// The latest limit stop of each kind that is still in force: its reset is ahead, and its session hasn't gone on
// since (a session that goes on before the reset is using credits, so the limit isn't stopping it).
// A limit lifted before its reset (a free reset Anthropic offers once, or an early reset for everyone): figures fetched
// after the stop show its window well under 100% before its reset time. Nothing else in the figures says so (seen on
// 2026-12-10: the weekly limit went from 100% to 0.7% five minutes after a stop, with the same resets_at). "Well under"
// so a figure like 99.6% isn't taken for a reset; a real one drops to about 0%. Figures from before the stop don't
// count: they can lag it by minutes.
export const LIFT_BELOW_PERCENT = 90;

// Whether `l` is lifted by these figures: their fetch time, or null. `snap`: the figures of the account the stop belongs
// to. Each fetch gives a later time, and figures can climb back over the line, so callers remember the first sighting
// (rememberLifts). A stop that went on counts only figures fetched before it did: later ones say nothing about the
// time it waited (it may have gone on with extra usage, and the reset come after).
export function liftedAt(l: Pick<LimitEvent, 'hitAt' | 'resetsAt' | 'limitType'> & { continuedAt?: number | null }, snap: Pick<UsageSnapshot, 'fetchedAt' | 'fiveHour' | 'weekly'> | null | undefined): number | null {
    if (!snap || l.resetsAt === null || snap.fetchedAt <= l.hitAt || snap.fetchedAt >= l.resetsAt) return null;
    if (l.continuedAt != null && snap.fetchedAt > l.continuedAt) return null;
    const w = l.limitType === 'five_hour' ? snap.fiveHour : l.limitType === 'seven_day' || l.limitType === 'seven_day_overage_included' ? snap.weekly : null;
    const used = w ? w.precise ?? w.percent : null;
    return used !== null && used < LIFT_BELOW_PERCENT ? snap.fetchedAt : null;
}

// Says when a stop was lifted early (liftedAt with the right account's figures), or null: for activeStops and the
// Limits tab's lists.
export type Lifted = (l: LimitEvent, f: SessionFile) => number | null;

// A Lifted that keeps the first time each stop (by its id) was seen lifted in `known`: a later fetch doesn't move the
// reset's time on, and use climbing back over 90% before the planned reset doesn't put the stop back in force. A stop
// that went on is judged only on figures from before it did (liftedAt), so its saved time is one it was seen at while
// it waited.
export function rememberLifts(known: Map<string, number>, judge: Lifted): Lifted {
    return (l, f) => {
        const seen = known.get(l.id);
        if (seen !== undefined) return seen;
        const at = judge(l, f);
        if (at !== null) known.set(l.id, at);
        return at;
    };
}

// Where each window's use counts from after an early reset, for windowView's liftedFrom: the stop that was reset early
// (the latest lift among the stops of its kind whose reset is still ahead). Its stop, not its lift: the lift's time is
// only when figures first showed it, which can be hours late (VS Code closed), and the limit held from the stop to the
// reset, so nothing was used in between. Not just the latest stop's: a later stop that wasn't lifted (used up again,
// then extra usage) doesn't undo the earlier reset, and the use from before it still doesn't count.
export function windowLifts(files: SessionFile[], now: number, lifted: Lifted): { fiveHour: number | null; weekly: number | null } {
    const out: { fiveHour: number | null; weekly: number | null } = { fiveHour: null, weekly: null };
    const latest: { fiveHour: number; weekly: number } = { fiveHour: -Infinity, weekly: -Infinity };
    for (const f of files) {
        for (const l of f.limits) {
            if (l.resetsAt === null || l.resetsAt <= now) continue;
            const kind = l.limitType === 'five_hour' ? 'fiveHour' : l.limitType === 'seven_day' || l.limitType === 'seven_day_overage_included' ? 'weekly' : null;
            if (!kind) continue;
            const at = lifted(l, f);
            if (at !== null && at > latest[kind]) {
                latest[kind] = at;
                out[kind] = l.hitAt;
            }
        }
    }
    return out;
}

export function activeStops(files: SessionFile[], now: number, lifted: Lifted = () => null): { fiveHour: LimitStop | null; weekly: LimitStop | null } {
    let fiveHour: [LimitEvent, SessionFile] | null = null;
    let weekly: [LimitEvent, SessionFile] | null = null;
    for (const f of files) {
        for (const l of f.limits) {
            if (l.limitType === 'five_hour') {
                if (!fiveHour || l.hitAt > fiveHour[0].hitAt) fiveHour = [l, f];
            } else if (l.limitType === 'seven_day' || l.limitType === 'seven_day_overage_included') {
                if (!weekly || l.hitAt > weekly[0].hitAt) weekly = [l, f];
            }
        }
    }
    // A stop lifted early isn't in force: the window shows its real figure, not 100%.
    const inForce = (s: [LimitEvent, SessionFile] | null): LimitStop | null => {
        if (!s) return null;
        const [l, f] = s;
        return l.resetsAt !== null && l.resetsAt > now && l.outcome === 'waiting' && lifted(l, f) === null ? { hitAt: l.hitAt, resetsAt: l.resetsAt } : null;
    };
    return { fiveHour: inForce(fiveHour), weekly: inForce(weekly) };
}

export interface ModelSpend {
    model: string;              // the model id, without a date suffix
    name: string;               // "Opus 5.5"
    requests: number;
    subagentRequests: number;   // of those, made by subagents
    tokens: ModelTokens;        // see ModelTokens
    used: number;               // input, output and cache writes
    cost: number | null;        // dollars at API list prices; null for a model without a price in prices.ts
    // The cost split by kind of token, in dollars (null without a price).
    parts: { input: number; output: number; writes: number; reads: number } | null;
}

// Use per model between `from` and `to`, the costliest first, with models that have no price last.
export function spendByModel(files: SessionFile[], from: number, to: number): ModelSpend[] {
    const byModel = new Map<string, { t: ModelTokens; sub: number }>();
    for (const f of files) {
        for (const [h, ms] of Object.entries(modelsOf(f))) {
            const block = Number(h);
            if (block + KIND_BUCKET_MS <= from || block >= to) continue;
            for (const [model, t] of Object.entries(ms)) {
                const key = modelKey(model);
                let g = byModel.get(key);
                if (!g) byModel.set(key, (g = { t: [0, 0, 0, 0, 0, 0, 0], sub: 0 }));
                for (let i = 0; i < g.t.length; i++) g.t[i] += t[i];
                if (f.kind === 'subagent') g.sub += t[5];
            }
        }
    }
    const out: ModelSpend[] = [];
    for (const [model, { t, sub }] of byModel) {
        if (t[5] === 0) continue;
        const p = priceOf(model);
        let parts: ModelSpend['parts'] = null;
        if (p) {
            // At the base price; the stored total also has Haiku 5.5's long-prompt price, so scale the parts to it.
            const raw = { input: dollars(p, t[0], 0, 0, 0, 0), output: dollars(p, 0, t[1], 0, 0, 0), writes: dollars(p, 0, 0, t[2], t[3], 0), reads: dollars(p, 0, 0, 0, 0, t[4]) };
            const sum = raw.input + raw.output + raw.writes + raw.reads;
            const k = sum > 0 ? t[6] / sum : 1;
            parts = { input: raw.input * k, output: raw.output * k, writes: raw.writes * k, reads: raw.reads * k };
        }
        out.push({
            model,
            name: modelName(model),
            requests: t[5],
            subagentRequests: sub,
            tokens: t,
            used: t[0] + t[1] + t[2] + t[3],
            cost: p ? t[6] : null,
            parts,
        });
    }
    return out.sort((a, b) => (a.cost === null) !== (b.cost === null) ? (a.cost === null ? 1 : -1) : (b.cost ?? b.used) - (a.cost ?? a.used));
}

export interface KindSpend {
    key: string;                // prompt, reply, shell, read, edit, web, skills, mcp, agent, tools
    used: number;               // input, output and cache writes
    cacheReads: number;
    cost: number;               // what 'used' costs at each request's own model's prices (costOf; cache reads left out)
    // For skills, MCP servers and other tools: each one, largest first, with its tokens and cost as above.
    items: { name: string; used: number; cost: number }[];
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
    const groups = new Map<string, { used: number; cacheReads: number; cost: number; items: Map<string, [number, number]> }>();
    for (const f of files) {
        for (const [h, ks] of Object.entries(kindsOf(f))) {
            const hour = Number(h);
            if (hour + KIND_BUCKET_MS <= from || hour >= to) continue;
            for (const [kind, t] of Object.entries(ks)) {
                const [key, item] = groupOf(kind);
                let g = groups.get(key);
                if (!g) groups.set(key, (g = { used: 0, cacheReads: 0, cost: 0, items: new Map() }));
                g.used += used(t);
                g.cacheReads += t[3];
                g.cost += costOf(t);
                if (item !== null) {
                    const it = g.items.get(item) ?? [0, 0];
                    g.items.set(item, [it[0] + used(t), it[1] + costOf(t)]);
                }
            }
        }
    }
    return [...groups.entries()]
        .map(([key, g]) => ({
            key,
            used: g.used,
            cacheReads: g.cacheReads,
            cost: g.cost,
            items: [...g.items.entries()].map(([name, [u, c]]) => ({ name, used: u, cost: c })).sort((a, b) => b.used - a.used),
        }))
        .filter((g) => g.used > 0)
        .sort((a, b) => b.used - a.used);
}

export interface SessionSpend {
    id: string;
    title: string;
    project: string;
    lastAt: number;
    account: string | null;     // the account, when it isn't the active one (see SessionFile.account)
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
            account: s.account ?? null,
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
    model: string | null;       // the conversation's latest model, as people say it ("Opus 5.5")
    window: number | null;      // that model's context window in tokens, if known
    account: string | null;     // the account, when it isn't the active one (see SessionFile.account)
}

// The conversations used in the last `withinMs`, with when their cache expires. Anthropic keeps a conversation's
// cached context for its lifetime (an hour for Claude Code's sessions here) after the last request that used it; the
// next message after that writes the whole context again, which "Where tokens went" counts as a reload.
// `windowOf`: a conversation's context window as Claude Code measures it (contextWindow.ts), the model's own by default.
export function cacheStates(
    files: SessionFile[],
    now: number,
    withinMs: number,
    home: string,
    windowOf: (model: string | null, file: SessionFile) => number | null = (model) => contextWindowOf(model),
): CacheState[] {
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
            model: s.lastModel ? modelName(s.lastModel) : null,
            window: windowOf(s.lastModel, s),
            account: s.account ?? null,
        });
    }
    return out.sort((a, b) => b.expiresAt - a.expiresAt);
}

export interface ChatRow {
    id: string;
    title: string;
    project: string;
    lastAt: number;             // its latest reply, or when its file last changed for a chat with no reply yet
    model: string | null;
    account: string | null;     // the account, when it isn't the active one (see SessionFile.account)
    // Remote Control is on: the chat's file names a link (SessionFile.remote) that a running Claude process holds
    // (`live`, from remoteControlLinks in claudeUsage.ts). null when Headroom can't tell (`live` is null).
    remote: boolean | null;
}

// The RC tab's chats: the last 30 days.
export const CHAT_DAYS = 30;

// The chats used in the last `withinMs`, most recent first, for the RC tab. One row per session, even when another
// account's scanner holds a copy of it. A link is on for one chat only, the most recent that names it: Claude Code's
// process holds one chat at a time, and a resumed or copied chat can carry an older chat's link.
export function chatList(files: SessionFile[], home: string, live: Set<string> | null, now: number, withinMs = CHAT_DAYS * DAY): ChatRow[] {
    const groups = new Map<string, SessionFile[]>();
    for (const f of files) {
        const g = groups.get(f.sessionId);
        if (g) g.push(f);
        else groups.set(f.sessionId, [f]);
    }
    const seen = new Set<string>();
    const claimed = new Set<string>();
    const out: ChatRow[] = [];
    const recent = (s: SessionFile) => s.lastAt || s.mtimeMs;
    const chats = files.filter((f) => f.kind === 'session' && recent(f) >= now - withinMs).sort((a, b) => recent(b) - recent(a));
    for (const s of chats) {
        if (seen.has(s.sessionId)) continue;
        seen.add(s.sessionId);
        // Any copy of the chat may hold the latest record: they're the same file read through different accounts.
        const link = groups.get(s.sessionId)!.map((f) => f.remote).find((r) => r) ?? null;
        const on = live !== null && link !== null && live.has(link) && !claimed.has(link);
        if (on) claimed.add(link!);
        out.push({
            id: s.sessionId,
            title: s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session',
            project: projectOf(groups.get(s.sessionId)!, home),
            lastAt: recent(s),
            model: s.lastModel ? modelName(s.lastModel) : null,
            account: s.account ?? null,
            remote: live === null ? null : on,
        });
    }
    return out;
}
