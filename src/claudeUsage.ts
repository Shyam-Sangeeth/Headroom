import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

function configPath(): string {
    const dir = process.env.CLAUDE_CONFIG_DIR;
    return dir ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
}

// The parsed file, parsed again only when its text changes: it's about 200 KB, and every update of the view, the
// status bar and the refresher's check reads it. Reading it takes a fraction of a millisecond; parsing is what costs.
// Comparing the text is exact, where the file's times weren't: on Windows two quick rewrites of the same size could
// keep the same change time (found on 2026-12-08 by a test that failed every other run). Callers must not change the
// object.
let cache: { file: string; text: string; cfg: any } | undefined;
function readConfig(): any {
    const file = configPath();
    const text = fs.readFileSync(file, 'utf8');
    if (cache?.file === file && cache.text === text) return cache.cfg;
    const cfg = JSON.parse(text);
    cache = { file, text, cfg };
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
}

// From ~/.claude.json: signed in with a Claude plan when its organization is one of the plan types, or when Claude
// Code has saved plan-limit figures (which only plans have). Otherwise API billing. Without the file at all (Claude
// Code not set up yet), a plan, so nothing is hidden.
export function readAccount(): Account {
    let cfg: any;
    try {
        cfg = readConfig();
    } catch {
        return { billing: 'plan', plan: null };
    }
    const plan = planOf(cfg);
    if (plan || cfg?.cachedUsageUtilization) return { billing: 'plan', plan };
    return { billing: 'api', plan: null };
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

export function readUsage(): UsageSnapshot | null {
    let cfg: any;
    try {
        cfg = readConfig();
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
export function configChangedAt(): number {
    try {
        return fs.statSync(configPath()).mtimeMs;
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
