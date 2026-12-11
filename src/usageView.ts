// What the Usage tab shows, the limit alerts and the cache warning, put together from the session files and the
// saved figures. Doesn't import vscode, so the tests can run it.
import { BigRequest, SessionFile, Tokens, tokensOf, topOf } from './scanner';
import { UsageSnapshot } from './claudeUsage';
import { UsageReport } from './usageReport';
import { activeStops, cacheStates, CacheState, DAY, HOUR, Lifted, liftedAt, limitWindowKey, windowLifts, ModelSpend, projectOf, spendByKind, spendByModel, spendBySession, sumTokens, used, windowView, WindowView } from './usageMath';
import { customPrices, PLAN_PRICES, PRICES_AS_OF } from './prices';

// A cache expiring this soon shows in the status bar.
export const CACHE_WARN_MS = 10 * 60_000;

// Tokens per 10-minute bucket, over every session.
export function tokenBuckets(files: SessionFile[]): Map<number, Tokens> {
    const buckets = new Map<number, Tokens>();
    for (const f of files) {
        for (const [k, t] of Object.entries(tokensOf(f))) {
            const b = Number(k);
            const cur = buckets.get(b);
            if (cur) for (let i = 0; i < cur.length; i++) cur[i] += t[i];
            else buckets.set(b, [...t] as Tokens);
        }
    }
    return buckets;
}

// What a reply costs in the conversation used most recently: the average of its last few replies.
export function latestReplyCost(files: SessionFile[]): number | null {
    let latest: SessionFile | undefined;
    for (const f of files) {
        const at = f.recent[f.recent.length - 1]?.at ?? 0;
        if (at > (latest?.recent[latest.recent.length - 1]?.at ?? 0)) latest = f;
    }
    return latest && latest.recent.length > 0 ? latest.recent.reduce((a, r) => a + r.cost, 0) / latest.recent.length : null;
}

// The latest Claude Code reply on this PC: when the session-file figures last changed.
export function lastReplyAt(files: SessionFile[]): number {
    return Math.max(0, ...files.map((f) => f.lastAt || 0));
}

export interface LimitsView {
    fetchedAt: number;
    plan: string | null;
    fiveHour: WindowView | null;
    weekly: WindowView | null;
    modelWeekly: (WindowView | null)[];
    weeklyBreakdown: UsageSnapshot['weeklyBreakdown'];
    credits: UsageSnapshot['credits'];
}

// The plan limits as the meters show them: the saved figures, with any limit stop in the session files winning.
export function limitsView(
    snap: UsageSnapshot | null,
    files: SessionFile[],
    now: number,
    buckets = tokenBuckets(files),
    replyCost = latestReplyCost(files),
    lifted?: Lifted,
): LimitsView | null {
    if (!snap) return null;
    // The extension passes its remembered lifts (rememberLifts); without them, these figures judge.
    const judge: Lifted = lifted ?? ((l) => liftedAt(l, snap));
    const stops = activeStops(files, now, judge);
    // A window reset early counts its use from the reset (WindowView.liftedFrom).
    const lifts = windowLifts(files, now, judge);
    return {
        fetchedAt: snap.fetchedAt,
        plan: snap.plan,
        fiveHour: windowView(snap.fiveHour, 5 * HOUR, HOUR, snap.fetchedAt, buckets, replyCost, stops.fiveHour, false, lifts.fiveHour),
        weekly: windowView(snap.weekly, 7 * DAY, DAY, snap.fetchedAt, buckets, replyCost, stops.weekly, true, lifts.weekly),
        modelWeekly: snap.modelWeekly.map((w) => windowView(w, 7 * DAY, DAY, snap.fetchedAt, buckets, replyCost)),
        weeklyBreakdown: snap.weeklyBreakdown,
        credits: snap.credits,
    };
}

// The starts of the last 7 local days, today last.
export function lastSevenDays(now: number): number[] {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const out: number[] = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date(midnight);
        d.setDate(midnight.getDate() - i);
        out.push(d.getTime());
    }
    return out;
}

export interface BigRequestView {
    sessionId: string;
    title: string;
    project: string;
    subagent: boolean;          // made by one of the session's subagents
    at: number;
    feed: string;               // see BigRequest
    gapMs: number | null;
    tokens: Tokens;
    used: number;               // input, output and cache writes, as "Where tokens went" counts
    share: number;              // of all tokens used from `from` to `to`, 0-1
    account: string | null;     // the account, when it isn't the active one (see SessionFile.account)
}

// The largest single requests from `from` to `to`, each with its share of all the tokens used then.
export function biggestRequests(files: SessionFile[], buckets: Map<number, Tokens>, from: number, to: number, home: string, n = 8): BigRequestView[] {
    const total = used(sumTokens(buckets, from, to));
    const candidates: { f: SessionFile; r: BigRequest }[] = [];
    for (const f of files) for (const r of topOf(f)) if (r.at >= from && r.at < to) candidates.push({ f, r });
    // The session's name and folder only for the ones shown.
    return candidates
        .sort((a, b) => used(b.r.tokens) - used(a.r.tokens))
        .slice(0, n)
        .map(({ f, r }) => {
            const group = files.filter((x) => x.sessionId === f.sessionId);
            const main = group.find((x) => x.kind === 'session');
            return {
                sessionId: f.sessionId,
                title: (main && (main.customTitle || main.aiTitle || main.lastPrompt)) || 'Untitled session',
                project: projectOf(group, home),
                subagent: f.kind === 'subagent',
                at: r.at,
                feed: r.feed,
                gapMs: r.gapMs,
                tokens: r.tokens,
                used: used(r.tokens),
                share: total > 0 ? used(r.tokens) / total : 0,
                account: f.account ?? null,
            };
        });
}

export interface ModelPeriod {
    key: 'today' | 'week' | 'month';
    from: number;
    coveredMs: number;          // how much of the period the session files cover, to scale it to a month
    rows: ModelSpend[];
    cost: number;               // the priced models' total, in dollars
    requests: number;
    parts: { input: number; output: number; writes: number; reads: number };
}

// "Models and API cost": which models did the work today, in the last 7 days and in the last 30, and what it would
// cost on the Claude API; and what the plan costs, to compare. `otherPlans`: the plans of the other accounts whose
// files are in `files`, so the cost of all of them is set against all their plans together.
// `activePlan`: the active account's plan from its sign-in, for when no usage figures are saved yet (`snap` is null).
export function modelsView(files: SessionFile[], buckets: Map<number, Tokens>, snap: UsageSnapshot | null, planPriceSetting: number, now: number, otherPlans: (string | null)[] = [], activePlan: string | null = null) {
    let dataFrom = now;
    for (const b of buckets.keys()) if (b < dataFrom) dataFrom = b;
    const midnight = (daysBack: number) => {
        const d = new Date(now);
        d.setHours(0, 0, 0, 0);
        d.setDate(d.getDate() - daysBack);
        return d.getTime();
    };
    const periods: ModelPeriod[] = (
        [
            ['today', midnight(0)],
            ['week', midnight(6)],
            ['month', midnight(29)],
        ] as const
    ).map(([key, from]) => {
        const rows = spendByModel(files, from, now + 1);
        const parts = { input: 0, output: 0, writes: 0, reads: 0 };
        for (const r of rows) if (r.parts) for (const k of Object.keys(parts) as (keyof typeof parts)[]) parts[k] += r.parts[k];
        return {
            key,
            from,
            coveredMs: Math.max(0, now - Math.max(from, dataFrom)),
            rows,
            cost: rows.reduce((a, r) => a + (r.cost ?? 0), 0),
            requests: rows.reduce((a, r) => a + r.requests, 0),
            parts,
        };
    });
    const plans = [snap?.plan ?? activePlan, ...otherPlans];
    const known = plans.map((p) => (p ? PLAN_PRICES[p] ?? null : null));
    // Several accounts: their plans' prices added up, and only when every one is known.
    const defaultPrice = known.every((p) => p !== null) ? known.reduce((a, p) => a! + p!, 0) : null;
    const planName = plans.length === 1 ? plans[0] : plans.every((p) => p) ? plans.join(' + ') : null;
    const price = planPriceSetting > 0 ? planPriceSetting : defaultPrice;
    return {
        periods,
        plan: price ? { name: planName, count: plans.length, price, fromSetting: planPriceSetting > 0, defaultPrice } : null,
        pricesAsOf: PRICES_AS_OF,
        customPrices: customPrices(),
    };
}

// Everything the Usage tab shows. `planPrice` is the headroom.planPrice setting: 0 for the plan's own price.
// `files` feed the activity sections (tokens per day, where tokens went, models and cost, biggest requests, caches):
// with several accounts, every account's files. The limits and their estimates come from `limitFiles` alone, the
// active account's: another account's use doesn't count against this one's limits. `otherPlans` as modelsView.
export function usageView(
    files: SessionFile[],
    snap: UsageSnapshot | null,
    report: UsageReport | null,
    home: string,
    now = Date.now(),
    planPrice = 0,
    limitFiles: SessionFile[] = files,
    otherPlans: (string | null)[] = [],
    windowOf?: (model: string | null, file: SessionFile) => number | null,
    activePlan: string | null = null,
    lifted?: Lifted,
) {
    const buckets = tokenBuckets(files);
    const limitBuckets = limitFiles === files ? buckets : tokenBuckets(limitFiles);
    const starts = lastSevenDays(now);
    const days = starts.map((start) => {
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        return { start, tokens: sumTokens(buckets, start, end.getTime()) };
    });
    return {
        snapshot: limitsView(snap, limitFiles, now, limitBuckets, undefined, lifted),
        days,
        lastReplyAt: lastReplyAt(limitFiles),
        // The conversations used in the last day, with when their cache expires.
        caches: cacheStates(files, now, DAY, home, windowOf),
        // The conversations used in the last 7 days, with how full their context window is.
        contexts: cacheStates(files, now, 7 * DAY, home, windowOf).sort((a, b) => b.lastAt - a.lastAt),
        // /usage's tips and sign-in warning, from the dashboard's last background run.
        report,
        // Where the tokens went: the 7 days together, and each day.
        spend: {
            week: spendByKind(files, starts[0], now),
            days: starts.map((start) => spendByKind(files, start, start + DAY)),
            // The sessions used in these 7 days, each with its own breakdown.
            sessions: spendBySession(files, starts[0], now, starts, DAY, home),
        },
        models: modelsView(files, buckets, snap, planPrice, now, otherPlans, activePlan),
        // The largest single requests of the 7 days.
        biggest: biggestRequests(files, buckets, starts[0], now + 1, home),
    };
}

export interface LimitAlert {
    key: string;     // shown once per key: the limit, its window and the kind of alert
    message: string;
    // The limit's whole state in one or two sentences, for a notification that shows several alerts at once.
    summary: string;
}

// Limit alerts: at 75% and at `highAt` (the headroom.alertPercent setting, 90 by default) of a limit (the percentage
// Anthropic reports, not the estimate), and when the projection runs it out within 30 minutes. A limit already
// reached needs none: Claude Code has said so in the session. With `highAt` at 75 or below, only the high alert is left.
export function limitAlerts(limits: LimitsView | null, now: number, highAt = 90): LimitAlert[] {
    if (!limits) return [];
    const out: LimitAlert[] = [];
    for (const w of [limits.fiveHour, limits.weekly, ...limits.modelWeekly]) {
        if (!w || w.hasReset || w.resetsAt === null || w.reachedAt !== null) continue;
        const name = w.label.charAt(0).toLowerCase() + w.label.slice(1);
        const resets = `resets ${new Date(w.resetsAt).toLocaleString(undefined, { weekday: w.label.startsWith('5-hour') ? undefined : 'short', hour: 'numeric', minute: '2-digit' })}`;
        // A window reset early keeps its reset time: the alerts after the reset are new ones.
        const windowKey = `${w.label}:${limitWindowKey(w.resetsAt)}${w.liftedFrom ? `:after${limitWindowKey(w.liftedFrom)}` : ''}`;
        const high = w.percent >= highAt;
        const used = high ? `Your Claude ${name} is ${w.percent}% used: almost at the limit.` : w.percent >= 75 && highAt > 75 ? `Your Claude ${name} is ${w.percent}% used.` : null;
        const runsOut = w.runsOutAt !== null && w.runsOutAt - now <= 30 * 60_000 && w.runsOutAt > now;
        const at = runsOut ? new Date(w.runsOutAt!).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
        const pace = w.forecast ? 'At your usual pace' : 'At your current pace';
        const summary = [
            used,
            runsOut ? (used ? `${pace} it runs out at about ${at}, before it ${resets}.` : `${pace}, your Claude ${name} runs out at about ${at}, before it ${resets}.`) : `It ${resets}.`,
        ]
            .filter((x) => x)
            .join(' ');
        if (used) out.push({ key: `${windowKey}:${high ? highAt : 75}`, message: `${used} It ${resets}.`, summary });
        if (runsOut) out.push({ key: `${windowKey}:runout`, message: `${pace}, your Claude ${name} runs out at about ${at}, before it ${resets}.`, summary });
    }
    return out;
}

// One notification for the alerts that are new now: each limit's summary once, in order. Null when none is new.
// Installing Headroom when limits are already high used to show up to two notifications per limit at once.
export function alertNotice(fresh: LimitAlert[]): string | null {
    const summaries = [...new Set(fresh.map((a) => a.summary))];
    return summaries.length > 0 ? summaries.join(' ') : null;
}

// The status bar warning for the conversation whose cache expires next, within CACHE_WARN_MS. Null when none does.
export function cacheWarning(caches: CacheState[], now: number): { text: string; tooltip: string } | null {
    const soon = caches
        .filter((c) => c.expiresAt > now && c.expiresAt - now <= CACHE_WARN_MS)
        .sort((a, b) => a.expiresAt - b.expiresAt)[0];
    if (!soon) return null;
    const left = Math.max(1, Math.round((soon.expiresAt - now) / 60_000));
    return {
        text: `$(history) Cache ${left}m`,
        tooltip:
            `"${soon.title}" (${soon.project}): its cache expires at about ${new Date(soon.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.\n` +
            `A message after that writes its whole context again, about ${Math.round(soon.context / 1000)}K tokens. Click to open Headroom.`,
    };
}

// The Usage tab's sections, in their default order, by the keys the headroom.usageSections setting uses.
export const USAGE_SECTIONS = ['limits', 'credits', 'tokens', 'spend', 'models', 'biggest'] as const;
// The ones a new install shows: all of them, in that order (the user's choice on 2026-12-10).
export const DEFAULT_USAGE_SECTIONS: readonly string[] = [...USAGE_SECTIONS];

// The sections to show, in order, from the setting: each known key once, anything else dropped. A setting that isn't a
// list gives the default; an empty list hides them all.
export function usageSections(setting: unknown): string[] {
    if (!Array.isArray(setting)) return [...DEFAULT_USAGE_SECTIONS];
    const known = new Set<string>(USAGE_SECTIONS);
    const out: string[] = [];
    for (const k of setting) if (typeof k === 'string' && known.has(k) && !out.includes(k)) out.push(k);
    return out;
}

// The collapsed sections, as stored or as the panel sends them: known keys only, each once. Anything else is none.
export function collapsedSections(value: unknown): string[] {
    return Array.isArray(value) ? usageSections(value) : [];
}

// The plans the plan price adds up (the active account's first, then the other signed-in accounts'), each with its US
// price, or null when Headroom knows none (Team, Enterprise): the Settings tab's "$40 a month: 2 Pro plans (Main and
// Work) at $20 each".
export function planPricesOf(accounts: { name: string; plan: string | null }[]): { name: string; plan: string | null; price: number | null }[] {
    return accounts.map((a) => ({ name: a.name, plan: a.plan, price: a.plan ? PLAN_PRICES[a.plan] ?? null : null }));
}

// The RC tab (a beta) shows when it's turned on and the account is on a Claude plan: Remote Control needs a claude.ai
// sign-in, so not with an API key or a cloud provider (Claude Code's docs, read on 2026-12-11).
export function remoteControlAvailable(turnedOn: boolean, billing: 'plan' | 'api'): boolean {
    return turnedOn && billing !== 'api';
}
