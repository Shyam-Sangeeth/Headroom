import * as fs from 'fs';
import * as os from 'os';
import { claudeConfigFile } from './claudeDir';

// The plan-limit figures Claude Code itself keeps in its config file (~/.claude.json, "cachedUsageUtilization"):
// what /usage shows, saved by Claude Code each time it asks Anthropic (about every half hour while it runs). The
// dashboard only reads them; it never asks Anthropic itself or touches the login.

export interface LimitWindow {
    label: string;
    percent: number;            // used, 0-100: the whole number /usage shows (Anthropic rounds it up)
    precise: number | null;     // the same with one decimal, e.g. 9.1 where /usage shows 10
    resetsAt: number | null;    // ms
}

export interface UsageSnapshot {
    fetchedAt: number;          // ms, when Claude Code got these figures
    plan: string | null;
    fiveHour: LimitWindow | null;
    weekly: LimitWindow | null;
    modelWeekly: LimitWindow[]; // per-model weekly limits, when the plan has them
    weeklyBreakdown: { name: string; percent: number }[];
    credits: {
        enabled: boolean;
        offReason: string | null;
        currency: string;
        used: number | null;    // in currency units
        limit: number | null;
        percent: number | null;
    };
}

// The config file of the account Headroom follows (claudeDir.ts), unless a caller names another account's.
function configPath(file?: string): string {
    return file ?? claudeConfigFile();
}

// Each config file parsed, parsed again only when its text changes: it's about 200 KB, and every update of the view,
// the status bar and the refresher's check reads it. Reading it takes a fraction of a millisecond; parsing is what
// costs. Comparing the text is exact, where the file's times weren't: on Windows two quick rewrites of the same size
// could keep the same change time (found on 2026-12-08 by a test that failed every other run). One entry per file, so
// the Accounts tab reading several accounts doesn't throw the others away. Callers must not change the object.
const cache = new Map<string, { text: string; cfg: any }>();
function readConfig(file?: string): any {
    const f = configPath(file);
    const text = fs.readFileSync(f, 'utf8');
    const hit = cache.get(f);
    if (hit && hit.text === text) return hit.cfg;
    const cfg = JSON.parse(text);
    cache.set(f, { text, cfg });
    return cfg;
}

// The plan's name: by its rate-limit tier where that tells the Max sizes apart, else by the organization's type. Both
// are in ~/.claude.json's oauthAccount; Claude Code's own program maps these four types to its plans (checked in
// 2.1.337 on 2026-12-07).
const TIERS: Record<string, string> = {
    default_claude_ai: 'Pro',
    default_claude_max_5x: 'Max 5x',
    default_claude_max_20x: 'Max 20x',
};
const PLAN_TYPES: Record<string, string> = {
    claude_pro: 'Pro',
    claude_max: 'Max',
    claude_team: 'Team',
    claude_enterprise: 'Enterprise',
};

function planOf(cfg: any): string | null {
    const o = cfg?.oauthAccount;
    return TIERS[o?.organizationRateLimitTier] ?? PLAN_TYPES[o?.organizationType] ?? null;
}

// How Claude Code is paid for: a Claude plan (Pro, Max, Team, Enterprise: usage limits, no charge per token), or API
// billing (an Anthropic Console account or an API key: charged per token, no usage limits).
export type Billing = 'plan' | 'api';

export interface Account {
    billing: Billing;
    plan: string | null;
    // The signed-in Claude account's email (oauthAccount.emailAddress), shown in the Accounts tab; null with an API key
    // or before signing in.
    email: string | null;
    signedIn: boolean;          // a Claude sign-in (oauthAccount) is in the file
    // The signed-in account's id (oauthAccount.accountUuid): session files name their account by it.
    accountUuid: string | null;
}

// From ~/.claude.json (or `file`, another account's): signed in with a Claude plan when its organization is one of
// the plan types, or when Claude Code has saved plan-limit figures (which only plans have). Otherwise API billing.
// Without the file at all (Claude Code not set up yet), a plan, so nothing is hidden.
export function readAccount(file?: string): Account {
    let cfg: any;
    try {
        cfg = readConfig(file);
    } catch {
        return { billing: 'plan', plan: null, email: null, signedIn: false, accountUuid: null };
    }
    const o = cfg?.oauthAccount;
    const email = typeof o?.emailAddress === 'string' ? o.emailAddress : null;
    const signedIn = !!o && typeof o === 'object';
    const accountUuid = typeof o?.accountUuid === 'string' ? o.accountUuid : null;
    const plan = planOf(cfg);
    if (plan || cfg?.cachedUsageUtilization) return { billing: 'plan', plan, email, signedIn, accountUuid };
    return { billing: 'api', plan: null, email, signedIn, accountUuid };
}

// The Remote Control links whose Claude process is still running, or null when Claude Code keeps them in a form this
// doesn't know (then the RC tab says it can't tell). Claude Code keeps each link it holds open in ~/.claude.json's
// replBridgePlaceholders ({ <bridgeSessionId>: { pid, procStart, createdAt, usedAt, ... } }), with the process that
// holds it (seen on 2026-12-10, Claude Code 2.1.341: the two entries were the two chats with Remote Control on, and their
// pids two running claude processes; createdAt is in ms and matches procStart, the process's start). This field isn't
// documented, so the RC tab is a beta. A chat's own file says which link it has (SessionFile.remote), but a process that
// was killed never writes the empty record that ends it, so the process has to be running too, and be the same
// process: after a crash its pid may belong to another program. `sameProcess` says whether the pid's process started at
// `procStart` (true, false, or undefined while unknown; see processStarts, Windows only). Without an answer, a link
// made before the computer last started is taken as left over; the uptime that tells is only a fallback, since
// Windows' Fast Startup keeps it running across a shutdown.
// No file gives an empty set. A file that can't be read or parsed (Claude Code may be writing it) throws: the caller
// keeps its last answer, as an empty set would show every chat as off and offer to turn on, which is a toggle.
export function remoteControlLinks(
    file?: string,
    alive: (pid: number) => boolean = processAlive,
    bootAt = Date.now() - os.uptime() * 1000,
    sameProcess: (pid: number, procStart: string) => boolean | undefined = () => undefined,
): Set<string> | null {
    const out = new Set<string>();
    let cfg: any;
    try {
        cfg = readConfig(file);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return out;
        throw e;
    }
    const links = cfg?.replBridgePlaceholders;
    if (links === undefined || links === null) return out;
    if (typeof links !== 'object' || Array.isArray(links)) return null;
    const entries = Object.entries<any>(links);
    // Entries without a pid: the form changed.
    if (entries.length > 0 && entries.every(([, v]) => typeof v?.pid !== 'number')) return null;
    for (const [id, v] of entries) {
        if (typeof v?.pid !== 'number') continue;
        const same = typeof v.procStart === 'string' ? sameProcess(v.pid, v.procStart) : undefined;
        if (same === false) continue;
        // A minute's leeway: the boot time comes from the uptime, which isn't exact.
        if (same === undefined && typeof v.createdAt === 'number' && v.createdAt < bootAt - 60_000) continue;
        if (alive(v.pid)) out.add(id);
    }
    return out;
}

// Signal 0 only checks: it throws ESRCH when there is no such process, EPERM when there is one we may not signal.
function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function windowOf(label: string, w: any): LimitWindow | null {
    if (!w || typeof w !== 'object') return null;
    const precise = typeof w.utilization_precise === 'number' ? w.utilization_precise : null;
    const pct = typeof w.utilization === 'number' ? w.utilization : precise;
    if (pct === null) return null;
    const at = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
    const clamp = (v: number) => Math.max(0, Math.min(100, v));
    return { label, percent: clamp(pct), precise: precise === null ? null : clamp(precise), resetsAt: Number.isFinite(at) ? at : null };
}

function money(m: any): number | null {
    if (!m || typeof m.amount_minor !== 'number') return null;
    return m.amount_minor / Math.pow(10, typeof m.exponent === 'number' ? m.exponent : 2);
}

export function readUsage(file?: string): UsageSnapshot | null {
    let cfg: any;
    try {
        cfg = readConfig(file);
    } catch {
        return null;
    }
    const cached = cfg?.cachedUsageUtilization;
    const u = cached?.utilization;
    if (!u || typeof cached.fetchedAtMs !== 'number') return null;

    const modelWeekly: LimitWindow[] = [];
    for (const [key, label] of [
        ['seven_day_opus', 'Weekly Opus limit'],
        ['seven_day_sonnet', 'Weekly Sonnet limit'],
    ]) {
        const w = windowOf(label, u[key]);
        if (w) modelWeekly.push(w);
    }

    const rows = Array.isArray(u.seven_day_breakdown?.rows) ? u.seven_day_breakdown.rows : [];
    const extra = u.extra_usage ?? {};
    const spend = u.spend ?? {};
    const enabled = extra.is_enabled === true || spend.enabled === true;
    const decimals = typeof extra.decimal_places === 'number' ? extra.decimal_places : 2;
    const scaled = (v: unknown) => (typeof v === 'number' ? v / Math.pow(10, decimals) : null);
    let offReason: string | null = null;
    if (!enabled) {
        if (extra.user_disabled === true) offReason = 'Turned off in your Claude account';
        else if ((extra.disabled_reason ?? cfg.cachedExtraUsageDisabledReason) === 'org_level_disabled') offReason = 'Not available for your account';
        else offReason = 'Off';
    }

    return {
        fetchedAt: cached.fetchedAtMs,
        plan: planOf(cfg),
        fiveHour: windowOf('5-hour limit', u.five_hour),
        weekly: windowOf('Weekly limit', u.seven_day),
        modelWeekly,
        weeklyBreakdown: rows
            .filter((r: any) => typeof r?.display_name === 'string' && typeof r.percent === 'number')
            .map((r: any) => ({ name: r.display_name, percent: r.percent })),
        credits: {
            enabled,
            offReason,
            currency: spend.used?.currency ?? extra.currency ?? 'USD',
            used: money(spend.used) ?? scaled(extra.used_credits),
            limit: money(spend.limit) ?? scaled(extra.monthly_limit),
            percent: typeof spend.percent === 'number' ? spend.percent : typeof extra.utilization === 'number' ? extra.utilization : null,
        },
    };
}

// When ~/.claude.json last changed (ms), or 0 without one.
export function configChangedAt(file?: string): number {
    try {
        return fs.statSync(configPath(file)).mtimeMs;
    } catch {
        return 0;
    }
}

export function watchUsage(onChange: () => void): { dispose(): void } {
    const file = configPath();
    const listener = () => onChange();
    fs.watchFile(file, { interval: 5000 }, listener);
    return { dispose: () => fs.unwatchFile(file, listener) };
}
