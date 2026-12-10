// Workflow tips: habits Headroom can see in the session files that cost tokens, each with what to try instead. The
// extension shows them as notifications ("We noticed …. Consider …."), one at a time, each once, and never a kind
// the user turned off. Doesn't import vscode, so the tests can run it.
import { SessionFile, tokensOf, topOf } from './scanner';
import { HOUR, projectOf, spendByKind, spendByModel, used } from './usageMath';
import { contextWindowOf } from './prices';
import { UsageReport } from './usageReport';

// Every kind of tip, as the headroom.hiddenTips setting names them.
export const TIP_KINDS = ['reload', 'big-context', 'long-session', 'shell', 'opus-subagents', 'mcp-overhead'] as const;
export type TipKind = (typeof TIP_KINDS)[number];

// Each kind as the Settings tab lists it.
export const TIP_NAMES: Record<TipKind, string> = {
    reload: 'Coming back to a large chat after a break',
    'big-context': 'A chat with a very large context',
    'long-session': 'One chat used over many hours',
    shell: 'Long shell command output',
    'opus-subagents': 'Subagents on Opus',
    'mcp-overhead': "MCP servers you don't use",
};

export interface WorkflowTip {
    kind: TipKind;
    key: string;                // shown once per key: the kind and the chat, day or week it's about
    text: string;               // "We noticed …. Consider …."
    tab: 'usage' | 'cache';     // where Show Me goes
    sessionId: string | null;   // the chat it's about, if one
}

const DAY = 24 * HOUR;
// A reload this large, after a break, is worth a word: a few of these were the biggest requests of a week.
export const RELOAD_TOKENS = 150_000;
// A chat's context this large (and at least this share of its model's window).
export const BIG_CONTEXT_TOKENS = 400_000;
const BIG_CONTEXT_SHARE = 0.4;
// Requests in this many separate hours of the last day: Claude Code's own /usage tip counts 8.
export const LONG_SESSION_HOURS = 8;
// Shell output this share of the week's tokens, and at least this many.
const SHELL_SHARE = 0.35;
const SHELL_TOKENS = 1_000_000;
// Subagent requests on Opus in a week.
const OPUS_SUBAGENTS = 10;
// MCP tools under this share of the week while /usage says the servers weigh on every request.
const MCP_SHARE = 0.01;

// A chat's tips are about what just happened: only chats used this recently.
const RECENT_MS = 30 * 60_000;

// t is no later than now, and at most `ms` before it.
function within(t: number, now: number, ms: number): boolean {
    return t <= now && now - t <= ms;
}

function titleOf(s: SessionFile): string {
    return s.customTitle || s.aiTitle || s.lastPrompt || 'Untitled session';
}

function short(text: string): string {
    return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
}

function tokens(n: number): string {
    return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`;
}

function breakOf(ms: number): string {
    const h = ms / HOUR;
    if (h >= 48) return `${Math.round(h / 24)}-day`;
    if (h >= 1.5) return `${Math.round(h)}-hour`;
    return 'one-hour';
}

// Local midnight, for keys that hold for a day.
function dayKey(t: number): string {
    const d = new Date(t);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// The local Monday of t's week, for keys that hold for a week.
function weekKey(t: number): string {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return `w${dayKey(d.getTime())}`;
}

// The tips that apply now, the most useful first. `files` are every account's (the habits are the user's), `report`
// is /usage's last output (for the MCP servers' weight, which the session files don't show).
export function workflowTips(files: SessionFile[], report: UsageReport | null, now: number, home: string): WorkflowTip[] {
    const out: WorkflowTip[] = [];
    const sessions = files.filter((f) => f.kind === 'session' && now - (f.lastAt || 0) <= DAY);

    // Coming back to a large chat after its cache expired: the whole context was written again.
    for (const s of sessions) {
        const r = topOf(s).find((b) => b.feed === 'reload' && within(b.at, now, RECENT_MS) && b.gapMs !== null && b.gapMs > HOUR && used(b.tokens) >= RELOAD_TOKENS);
        if (!r) continue;
        out.push({
            kind: 'reload',
            key: `reload:${s.sessionId}:${dayKey(now)}`,
            text:
                `We noticed you came back to "${short(titleOf(s))}" after a ${breakOf(r.gapMs!)} break, so Claude wrote its whole context again: ${tokens(used(r.tokens))} tokens. ` +
                'Consider asking for a short summary, or running /compact, before you step away from a large chat; or start the next session fresh from that summary.',
            tab: 'cache',
            sessionId: s.sessionId,
        });
    }

    // A chat whose context has grown very large: every reply reads all of it again.
    for (const s of sessions) {
        if (!within(s.mainAt, now, RECENT_MS)) continue;
        const window = contextWindowOf(s.lastModel);
        if (s.context < BIG_CONTEXT_TOKENS || (window && s.context < window * BIG_CONTEXT_SHARE)) continue;
        out.push({
            kind: 'big-context',
            key: `big-context:${s.sessionId}`,
            text:
                `We noticed "${short(titleOf(s))}" now carries ${tokens(s.context)} tokens of context, and every reply reads all of it again. ` +
                'Consider /compact, or a new chat started from a short summary when you move on to the next part of the task.',
            tab: 'cache',
            sessionId: s.sessionId,
        });
    }

    // One chat used across many hours: earlier tasks ride along in every reply.
    for (const s of sessions) {
        if (!within(s.mainAt, now, RECENT_MS)) continue;
        const group = files.filter((f) => f.sessionId === s.sessionId);
        const hours = new Set<number>();
        for (const f of group) {
            for (const [b, t] of Object.entries(tokensOf(f))) {
                const at = Number(b);
                if (within(at, now, DAY) && used(t) > 0) hours.add(Math.floor(at / HOUR));
            }
        }
        if (hours.size < LONG_SESSION_HOURS) continue;
        out.push({
            kind: 'long-session',
            key: `long-session:${s.sessionId}:${dayKey(now)}`,
            text:
                `We noticed "${short(titleOf(s))}" (${projectOf(group, home)}) has been in use in ${hours.size} separate hours since yesterday. Each earlier task stays in its context and is read again with every reply. ` +
                'Consider /clear, or a new chat, when you switch to another task.',
            tab: 'usage',
            sessionId: s.sessionId,
        });
    }

    const weekFrom = now - 7 * DAY;
    const week = spendByKind(files, weekFrom, now + 1);
    const total = week.reduce((a, k) => a + k.used, 0);

    // Shell output a large share of the week.
    const shell = week.find((k) => k.key === 'shell');
    if (shell && total > 0 && shell.used >= SHELL_TOKENS && shell.used / total >= SHELL_SHARE) {
        out.push({
            kind: 'shell',
            key: `shell:${weekKey(now)}`,
            text:
                `We noticed shell commands and their output were ${Math.round((shell.used / total) * 100)}% of your tokens this week (${tokens(shell.used)}). ` +
                'Consider asking Claude to keep output short: pipe long output through tail or grep, use quiet flags for builds and tests, or write logs to a file and search it.',
            tab: 'usage',
            sessionId: null,
        });
    }

    // Subagents running on Opus.
    const opus = spendByModel(files, weekFrom, now + 1)
        .filter((m) => /opus/i.test(m.model))
        .reduce((a, m) => a + m.subagentRequests, 0);
    if (opus >= OPUS_SUBAGENTS) {
        out.push({
            kind: 'opus-subagents',
            key: `opus-subagents:${weekKey(now)}`,
            text:
                `We noticed ${Math.round(opus)} subagent requests ran on Opus this week. ` +
                'Consider a smaller model (Sonnet or Haiku) for subagents that search and read: it leaves more of your limits for the main conversation.',
            tab: 'usage',
            sessionId: null,
        });
    }

    // MCP servers that weigh on every request but are hardly used. /usage gives their weight; the files give the use.
    const mcpTip = report?.periods.flatMap((p) => p.tips).find((t) => /MCP servers/i.test(t.text));
    const mcp = week.find((k) => k.key === 'mcp');
    if (mcpTip && total > 0 && (mcp?.used ?? 0) / total < MCP_SHARE) {
        const weight = mcpTip.detail ? ` (${mcpTip.detail})` : '';
        out.push({
            kind: 'mcp-overhead',
            key: `mcp-overhead:${weekKey(now)}`,
            text:
                `We noticed your MCP servers add to every request${weight}, but MCP tools were only ${(((mcp?.used ?? 0) / total) * 100).toFixed(1)}% of your tokens this week. ` +
                "Consider turning off the servers a project doesn't use (/mcp in Claude Code).",
            tab: 'usage',
            sessionId: null,
        });
    }

    return out;
}

// The kinds the headroom.hiddenTips setting turns off: known ones only.
export function hiddenTips(setting: unknown): TipKind[] {
    if (!Array.isArray(setting)) return [];
    return TIP_KINDS.filter((k) => setting.includes(k));
}

// At most one tip this often, so they stay worth reading; and none this soon after VS Code starts, when the scan has
// just caught up with everything since the last time.
export const TIP_GAP_MS = 4 * HOUR;
export const TIP_QUIET_MS = 5 * 60_000;

// The tip to show now, if any: the first one whose kind isn't hidden and that hasn't been shown (`seen`), once the
// last tip is TIP_GAP_MS old and VS Code has been running TIP_QUIET_MS.
export function tipToShow(tips: WorkflowTip[], hidden: readonly string[], seen: (key: string) => boolean, lastShownAt: number, startedAt: number, now: number): WorkflowTip | null {
    if (now - startedAt < TIP_QUIET_MS || now - lastShownAt < TIP_GAP_MS) return null;
    return tips.find((t) => !hidden.includes(t.kind) && !seen(t.key)) ?? null;
}
