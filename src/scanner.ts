import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { dollars, FALLBACK_PRICE, priceKey, priceOf } from './prices';
import { claudeHome } from './claudeDir';

// One usage limit that stopped a session: the record Claude Code writes when a request is refused with a
// rate_limit error (a synthetic assistant message with quotaLimits.resetsAt in Unix seconds).
export interface LimitEvent {
    id: string;                 // the record's uuid
    sessionId: string;
    hitAt: number;              // ms
    resetsAt: number | null;    // ms
    limitType: string | null;   // five_hour, seven_day, ...
    message: string;            // what Claude Code showed, e.g. "You've hit your 5-hour limit · resets 4:50am"
    cwd: string | null;
    // How the session went on after the limit. "superseded": the limit was hit again before anyone continued.
    outcome: 'waiting' | 'you' | 'automatic' | 'superseded';
    continuedAt: number | null;
    continuedVia: string | null; // the next prompt's origin kind, when it wasn't typed by the user
    // The Claude account signed in when the limit stopped the session (its accountUuid), from the session's latest
    // session-owner record; null in a file without one.
    owner?: string | null;
}

// Token counts: input, output, cache writes, cache reads, the number of replies they came from, and what they would
// cost on the Claude API in dollars (each reply at its own model's list price; see prices.ts).
export type Tokens = [number, number, number, number, number, number];

export const NO_TOKENS = (): Tokens => [0, 0, 0, 0, 0, 0];

// What tokens cost: their API price, which the estimates use to weigh replies against each other. Cache reads grow
// with the conversation, since every reply re-reads the whole context, so they make a long conversation cost more per
// reply. Counts without a price (made by hand, in tests) are priced as Opus 5.5 with the 1-hour cache.
export function costOf(t: Tokens | number[]): number {
    return t.length > 5 ? t[5] : dollars(FALLBACK_PRICE, t[0], t[1], 0, t[2], t[3]);
}

// A model's use: input, output, 5-minute cache writes, 1-hour cache writes, cache reads, replies, and dollars.
export type ModelTokens = [number, number, number, number, number, number, number];

export const BUCKET_MS = 10 * 60_000;

// One request among a file's largest, for "Biggest requests".
export interface BigRequest {
    at: number;
    tokens: Tokens;
    // What fed it: 'reload', 'prompt', the kind of the tool called before (see kindOfTool), or 'agent' in a
    // subagent's file.
    feed: string;
    gapMs: number | null;       // the time since the conversation's previous request
}

// How many of each file's largest requests are kept per local day. Per day, not per file: a session file can run
// for weeks, and its biggest requests of all time would crowd out this week's. Any run of whole local days (the Usage
// tab's 7 days start at midnight) then has its true top 8.
export const TOP_PER_DAY = 8;

function localDay(t: number): number {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

export interface SessionFile {
    file: string;
    // The account's name, on copies the extension makes of another account's files for the combined sections. The
    // scanner never sets it, so it's never in the cache.
    account?: string | null;
    accountId?: string | null;  // that account's id (AccountView.id), to find it again: names needn't be unique
    // A session's own file, or one of its subagents' files (only their tokens are read).
    kind: 'session' | 'subagent';
    sessionId: string;
    size: number;
    mtimeMs: number;
    offset: number;             // bytes read so far, always at the start of a line
    aiTitle: string | null;
    customTitle: string | null;
    lastPrompt: string | null;
    limits: LimitEvent[];
    // Tokens per 10-minute bucket (key: the bucket's start in ms). A streamed reply is written as several records
    // carrying the same message id and usage, so a reply is held in `pending` until the next one starts.
    tokens: Record<string, Tokens>;
    pending: {
        id: string;
        bucket: number;
        t: Tokens;
        at: number;
        feed: string;
        actions: string[];
        prevAt: number;
        model: string;
        write5m: number;        // the cache writes split by cache lifetime, for the price
        write1h: number;
        outCost: number;        // the output's share of t[5], which goes to what the reply did
        readCost: number;       // the cache reads' share of t[5], which no kind gets (see kindsOfReply)
    } | null;
    // The file's largest requests by tokens used (input, output and cache writes), per local day (key: its midnight in
    // ms), largest first.
    top: Record<string, BigRequest[]>;
    // Tokens per 15-minute block (key: its start in ms) and per kind of work (see kindOfTool): what each request's input
    // and cache writes carried (`feed`: the user's message, or the result of the tool called before), and what its
    // output was (a reply, or the tool it called).
    kinds: Record<string, Record<string, Tokens>>;
    // Per 15-minute block and model id, for "Models and API cost".
    models: Record<string, Record<string, ModelTokens>>;
    feed: string;
    lastAt: number;             // the latest reply's time (ms)
    // Claude is in the middle of a turn: its last reply called a tool, or a prompt or tool result has no answer yet.
    // With the file's time, whether the chat is running now (runningChats in limitList.ts).
    turnOpen?: boolean;
    // Which Claude account wrote the file, and from when: [from (ms), accountUuid], from the session-owner records
    // Claude Code writes every few replies. Chats shared between accounts (a linked projects folder) change owner when
    // reopened on another account, so each reply counts towards the account that made it (ownerAt in usageMath.ts).
    owners?: [number, string][];
    mainAt: number;             // the latest main-conversation request's time (ms)
    context: number;            // that request's context: input, cache writes and cache reads
    cacheTtlMs: number;         // how long its cache lives without use
    lastModel: string | null;
    // The cost (costOf) of the last few replies in the main conversation, newest last.
    recent: { id: string; at: number; cost: number }[];
    cwd: string | null;         // the folder of the session's latest reply
    // Replies per folder (key: the folder in lower case on Windows; value: [replies, the folder as written]). The
    // session's project is the folder most of its replies ran in: a session can start in one folder and move.
    cwds: Record<string, [number, string]>;
    // The chat's Remote Control link: the bridgeSessionId of its latest bridge-session record. null when that id is
    // empty (Claude Code writes an empty one when the chat closes or Remote Control is turned off) or there is none.
    // Whether it's live needs the Claude process too (remoteControlLinks in claudeUsage.ts).
    remote?: string | null;
}

// 14: Bedrock's and Vertex's model ids are known models now (2026-12-10), so their replies are costed again.
// 15: a kind's dollars leave out its cache reads, as its tokens do (2026-12-10).
// 16: each chat's Remote Control link (`remote`, for the RC tab), and a record whose marker text sits inside another
// record (a tool call's input) is read as that other record (2026-12-11).
const CACHE_VERSION = 16;

// How often the scan cache is saved at most.
const SAVE_EVERY_MS = 2 * 60_000;

// How often every session file is checked, in case the file watcher missed a change.
const SWEEP_MS = 60_000;

// The Claude Code folder Headroom follows (see claudeDir.ts): the active account's.
export { claudeHome };

export function projectsDir(home: string = claudeHome()): string {
    return path.join(home, 'projects');
}

// Byte patterns checked on each raw line before any JSON parsing: session files run to hundreds of MB.
const RATE_LIMIT = Buffer.from('"rate_limit"');
const AI_TITLE = Buffer.from('"type":"ai-title"');
const CUSTOM_TITLE = Buffer.from('"type":"custom-title"');
const LAST_PROMPT = Buffer.from('"type":"last-prompt"');
const TYPE_USER = Buffer.from('"type":"user"');
const TYPE_ASSISTANT = Buffer.from('"type":"assistant"');
const SESSION_OWNER = Buffer.from('"type":"session-owner"');
const BRIDGE_SESSION = Buffer.from('"type":"bridge-session"');
// /compact (or Claude Code's own compaction) writes this record with the context's new size, but no reply until the
// next message: `compactMetadata.postTokens`.
const COMPACT_BOUNDARY = Buffer.from('"subtype":"compact_boundary"');
const USAGE = Buffer.from('"usage":{');
const TOOL_RESULT = Buffer.from('"tool_result"');
const IS_META = Buffer.from('"isMeta":true');
// A user record that doesn't start a turn: Esc pressed, or a slash command and its output.
const INTERRUPTED = Buffer.from('[Request interrupted by user');
const COMMAND = Buffer.from('<command-name>');
const LOCAL_COMMAND = Buffer.from('<local-command');
// The stop reasons that end Claude's turn. A reply that stopped for a tool (or is still streaming) leaves it open.
const TURN_ENDED = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal']);

// Per-kind tokens are kept in 15-minute blocks: every timezone's midnight falls on one, so a day never shares a block.
export const KIND_BUCKET_MS = 15 * 60_000;

// The kind of work a tool call is, for the "Where tokens went" chart.
export function kindOfTool(name: string, input: any): string {
    if (name.startsWith('mcp__')) return `mcp:${name.split('__')[1] || 'other'}`;
    switch (name) {
        case 'Bash':
        case 'PowerShell':
        case 'BashOutput':
        case 'KillShell':
        case 'Monitor':
            return 'shell';
        case 'Read':
        case 'Grep':
        case 'Glob':
        case 'LS':
        case 'NotebookRead':
            return 'read';
        case 'Edit':
        case 'Write':
        case 'MultiEdit':
        case 'NotebookEdit':
            return 'edit';
        case 'WebFetch':
        case 'WebSearch':
            return 'web';
        case 'Skill':
            return `skill:${typeof input?.skill === 'string' ? input.skill : 'other'}`;
        case 'Agent':
        case 'Task':
            return 'agent';
        default:
            return `tool:${name}`;
    }
}

function textOf(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
            .join(' ');
    }
    return '';
}

function openLimit(s: SessionFile): LimitEvent | undefined {
    const last = s.limits[s.limits.length - 1];
    return last && last.outcome === 'waiting' ? last : undefined;
}

function addTokens(s: SessionFile, bucket: number, t: Tokens): void {
    const cur = s.tokens[bucket] ?? (s.tokens[bucket] = NO_TOKENS());
    for (let i = 0; i < cur.length; i++) cur[i] += t[i];
}

function addKind(s: SessionFile, hour: number, kind: string, t: Tokens): void {
    const h = s.kinds[hour] ?? (s.kinds[hour] = {});
    const cur = h[kind] ?? (h[kind] = NO_TOKENS());
    for (let i = 0; i < cur.length; i++) cur[i] += t[i];
}

// What fed a request. One that writes more to the cache than it reads from it is reloading the conversation: the
// cache expired (an hour's break), the conversation was compacted, or a session started or resumed. Most of a
// "message" is that, not what was typed.
function feedOf(p: NonNullable<SessionFile['pending']>): string {
    return p.t[2] > 20_000 && p.t[3] < p.t[2] ? 'reload' : p.feed;
}

function usedOf(t: Tokens): number {
    return t[0] + t[1] + t[2];
}

function bigRequest(s: SessionFile, p: NonNullable<SessionFile['pending']>): BigRequest {
    return { at: p.at, tokens: p.t, feed: s.kind === 'subagent' ? 'agent' : feedOf(p), gapMs: p.prevAt > 0 ? p.at - p.prevAt : null };
}

// Keeps a request if it is among its day's TOP_PER_DAY largest in the file.
function addTop(top: Record<string, BigRequest[]>, r: BigRequest): Record<string, BigRequest[]> {
    const day = localDay(r.at);
    const list = top[day] ?? [];
    if (list.length >= TOP_PER_DAY && usedOf(r.tokens) <= usedOf(list[list.length - 1].tokens)) return top;
    const next = [...list, r].sort((a, b) => usedOf(b.tokens) - usedOf(a.tokens)).slice(0, TOP_PER_DAY);
    return { ...top, [day]: next };
}

// Splits a finished reply by kind: input, cache writes and cache reads to what fed it, output to what it did. The
// dollars leave out the cache reads, as a kind's tokens do: they are the whole conversation read again, and would
// make a small tool result look as costly as the conversation (found in review on 2026-12-10).
function kindsOfReply(p: NonNullable<SessionFile['pending']>, kindOf: string): [string, Tokens][] {
    const t = p.t;
    const did = p.actions.length ? p.actions : [kindOf];
    const feed = feedOf(p);
    const out: [string, Tokens][] = [[feed, [t[0], 0, t[2], t[3], 0, t[5] - p.outCost - p.readCost]]];
    for (const a of did) out.push([a, [0, t[1] / did.length, 0, 0, 1 / did.length, p.outCost / did.length]]);
    return out;
}

function commitPending(s: SessionFile): void {
    const p = s.pending;
    if (!p) return;
    addTokens(s, p.bucket, p.t);
    const hour = Math.floor(p.at / KIND_BUCKET_MS) * KIND_BUCKET_MS;
    for (const [k, t] of kindsOfReply(p, s.kind === 'subagent' ? 'agent' : 'reply')) addKind(s, hour, k, t);
    s.top = addTop(s.top, bigRequest(s, p));
    const m = (s.models[hour] ??= {});
    const cur = (m[p.model] ??= [0, 0, 0, 0, 0, 0, 0]);
    const add: ModelTokens = [p.t[0], p.t[1], p.write5m, p.write1h, p.t[3], 1, p.t[5]];
    for (let i = 0; i < cur.length; i++) cur[i] += add[i];
    // A reply that called tools feeds the next request with their results.
    if (p.actions.length) s.feed = p.actions[0];
    s.pending = null;
}

let tokenRecords = 0;

function countTokens(s: SessionFile, r: any): void {
    const m = r.message;
    const u = m?.usage;
    if (!u || typeof m.id !== 'string' || m.model === '<synthetic>') return;
    const at = Date.parse(r.timestamp);
    if (!at) return;
    const model = typeof m.model === 'string' ? m.model : 'unknown';
    const input = u.input_tokens || 0;
    const output = u.output_tokens || 0;
    const writes = u.cache_creation_input_tokens || 0;
    const reads = u.cache_read_input_tokens || 0;
    // Cache writes by lifetime; a record without the split counts as the 5-minute cache, the API's default.
    const write1h = Math.min(writes, u.cache_creation?.ephemeral_1h_input_tokens || 0);
    const write5m = writes - write1h;
    const price = priceOf(model, input + writes + reads) ?? FALLBACK_PRICE;
    const t: Tokens = [input, output, writes, reads, 1, dollars(price, input, output, write5m, write1h, reads)];
    const outCost = dollars(price, 0, output, 0, 0, 0);
    const readCost = dollars(price, 0, 0, 0, 0, reads);
    // A streamed reply comes as several records with the same id: one per content block, each with the usage.
    const tools: string[] = (Array.isArray(m.content) ? m.content : [])
        .filter((c: any) => c && c.type === 'tool_use' && typeof c.name === 'string')
        .map((c: any) => (s.kind === 'subagent' ? 'agent' : kindOfTool(c.name, c.input)));
    if (s.pending && s.pending.id === m.id) {
        Object.assign(s.pending, { t, model, write5m, write1h, outCost, readCost });
        s.pending.actions.push(...tools);
    } else {
        commitPending(s);
        // The conversation's previous request, for how long a break came before this one: the main thread's, or in a
        // subagent's file the subagent's own.
        const prevAt = s.kind === 'session' && !r.isSidechain ? s.mainAt : s.lastAt;
        s.pending = { id: m.id, bucket: Math.floor(at / BUCKET_MS) * BUCKET_MS, t, at, feed: s.kind === 'subagent' ? 'agent' : s.feed, actions: tools, prevAt, model, write5m, write1h, outCost, readCost };
    }
    tokenRecords++;
    if (at > s.lastAt) s.lastAt = at;
    // The folder of the latest reply: a session can start in one folder and be resumed from its project's.
    if (typeof r.cwd === 'string') {
        s.cwd = r.cwd;
        const key = process.platform === 'win32' ? r.cwd.toLowerCase() : r.cwd;
        const c = s.cwds[key] ?? (s.cwds[key] = [0, r.cwd]);
        c[0]++;
    }
    if (s.kind === 'session' && !r.isSidechain) {
        // The conversation's cache: what the latest request sent (its context), and how long Anthropic keeps it
        // (an hour, or five minutes, by which cache the request wrote to; a request that wrote nothing keeps the last).
        s.mainAt = at;
        s.context = t[0] + t[2] + t[3];
        // The model of the same request as the context, for its window: a subagent's reply in this file (older
        // Claude Code kept them here) can be on another model.
        if (typeof m.model === 'string') s.lastModel = m.model;
        const cc = u.cache_creation;
        if (cc && (cc.ephemeral_1h_input_tokens || 0) > 0) s.cacheTtlMs = 3600_000;
        else if (cc && (cc.ephemeral_5m_input_tokens || 0) > 0) s.cacheTtlMs = 300_000;
        const last = s.recent[s.recent.length - 1];
        if (last && last.id === m.id) last.cost = costOf(t);
        else {
            s.recent.push({ id: m.id, at, cost: costOf(t) });
            if (s.recent.length > 5) s.recent.shift();
        }
    }
}

// The file's tokens per hour and kind, with the reply still being written.
export function kindsOf(s: SessionFile): Record<string, Record<string, Tokens>> {
    if (!s.pending) return s.kinds;
    const out: Record<string, Record<string, Tokens>> = {};
    for (const [h, ks] of Object.entries(s.kinds)) out[h] = { ...ks };
    const hour = Math.floor(s.pending.at / KIND_BUCKET_MS) * KIND_BUCKET_MS;
    const h = out[hour] ?? (out[hour] = {});
    for (const [k, t] of kindsOfReply(s.pending, s.kind === 'subagent' ? 'agent' : 'reply')) {
        h[k] = (h[k] ?? NO_TOKENS()).map((v, i) => v + t[i]) as Tokens;
    }
    return out;
}

// The file's use per 15-minute block and model, with the reply still being written.
export function modelsOf(s: SessionFile): Record<string, Record<string, ModelTokens>> {
    const p = s.pending;
    if (!p) return s.models;
    const out: Record<string, Record<string, ModelTokens>> = {};
    for (const [h, ms] of Object.entries(s.models)) out[h] = { ...ms };
    const hour = Math.floor(p.at / KIND_BUCKET_MS) * KIND_BUCKET_MS;
    const m = (out[hour] ??= {});
    const add: ModelTokens = [p.t[0], p.t[1], p.write5m, p.write1h, p.t[3], 1, p.t[5]];
    m[p.model] = (m[p.model] ?? [0, 0, 0, 0, 0, 0, 0]).map((v, i) => v + add[i]) as ModelTokens;
    return out;
}

// The file's largest requests of each day, with the reply still being written, largest first.
export function topOf(s: SessionFile): BigRequest[] {
    const top = s.pending ? addTop(s.top, bigRequest(s, s.pending)) : s.top;
    return Object.values(top)
        .flat()
        .sort((a, b) => usedOf(b.tokens) - usedOf(a.tokens));
}

// The file's tokens per bucket, with the reply still being written.
export function tokensOf(s: SessionFile): Record<string, Tokens> {
    if (!s.pending) return s.tokens;
    const out: Record<string, Tokens> = { ...s.tokens };
    const cur = out[s.pending.bucket] ?? NO_TOKENS();
    out[s.pending.bucket] = cur.map((v, i) => v + s.pending!.t[i]) as Tokens;
    return out;
}

function handleLine(s: SessionFile, line: Buffer): void {
    const isUsage = line.indexOf(USAGE) !== -1 && line.indexOf(TYPE_ASSISTANT) !== -1;
    if (s.kind === 'subagent') {
        if (!isUsage) return;
        try {
            const r = JSON.parse(line.toString('utf8'));
            if (r?.type === 'assistant') countTokens(s, r);
        } catch {
            // A broken line: skip it.
        }
        return;
    }
    // Records found by their marker text. The text can also sit unescaped inside another record (a tool call's input
    // object), so a line is taken as one of these only when its own type says so; any other line is read below.
    if (line.indexOf(SESSION_OWNER) !== -1 || line.indexOf(BRIDGE_SESSION) !== -1 || line.indexOf(COMPACT_BOUNDARY) !== -1) {
        let r: any;
        try {
            r = JSON.parse(line.toString('utf8'));
        } catch {
            return; // A broken line: skip it.
        }
        // The signed-in account, every few replies. A change starts a new owner just after the last reply so far.
        if (r?.type === 'session-owner') {
            if (typeof r.accountUuid === 'string') {
                const owners = s.owners ?? (s.owners = []);
                if (owners[owners.length - 1]?.[1] !== r.accountUuid) owners.push([s.lastAt + 1, r.accountUuid]);
            }
            return;
        }
        // Remote Control: Claude Code writes the chat's link (bridgeSessionId) as it goes, and an empty one when it ends.
        if (r?.type === 'bridge-session') {
            if (typeof r.bridgeSessionId === 'string') s.remote = r.bridgeSessionId || null;
            return;
        }
        // A compaction: the context is its new size from now on, not the last reply's (which showed the size before it).
        if (r?.subtype === 'compact_boundary') {
            const post = r.compactMetadata?.postTokens;
            if (!r.isSidechain && typeof post === 'number' && post > 0) s.context = post;
            return;
        }
    }
    // A message of the user's (not a tool's result, not a hidden reminder) feeds the next request.
    if (!isUsage && line.indexOf(TYPE_USER) !== -1 && line.indexOf(TOOL_RESULT) === -1 && line.indexOf(IS_META) === -1) s.feed = 'prompt';
    // A tool's result or a prompt opens Claude's turn; Esc and slash commands don't. Claude's replies are read below.
    if (!isUsage && line.indexOf(TYPE_USER) !== -1 && line.indexOf(IS_META) === -1) {
        s.turnOpen =
            line.indexOf(TOOL_RESULT) !== -1 ||
            (line.indexOf(INTERRUPTED) === -1 && line.indexOf(COMMAND) === -1 && line.indexOf(LOCAL_COMMAND) === -1);
    }
    const isLimit = line.indexOf(RATE_LIMIT) !== -1;
    const isTitle = line.indexOf(AI_TITLE) !== -1 || line.indexOf(CUSTOM_TITLE) !== -1 || line.indexOf(LAST_PROMPT) !== -1;
    const open = openLimit(s);
    const isTurn = open !== undefined && (line.indexOf(TYPE_USER) !== -1 || line.indexOf(TYPE_ASSISTANT) !== -1);
    if (!isLimit && !isTitle && !isTurn && !isUsage) return;

    let r: any;
    try {
        r = JSON.parse(line.toString('utf8'));
    } catch {
        return;
    }
    if (!r || typeof r !== 'object') return;

    switch (r.type) {
        case 'ai-title':
            if (typeof r.aiTitle === 'string') s.aiTitle = r.aiTitle;
            return;
        case 'custom-title':
            if (typeof r.customTitle === 'string') s.customTitle = r.customTitle;
            return;
        case 'last-prompt':
            if (typeof r.lastPrompt === 'string') s.lastPrompt = r.lastPrompt.replace(/\s+/g, ' ').trim().slice(0, 120);
            return;
    }
    if (r.type === 'assistant') countTokens(s, r);
    if (r.isSidechain) return;
    if (r.type === 'assistant') s.turnOpen = r.message?.model !== '<synthetic>' && !TURN_ENDED.has(r.message?.stop_reason);
    const at = Date.parse(r.timestamp) || 0;

    if (r.type === 'assistant' && r.error === 'rate_limit') {
        const q = r.quotaLimits ?? r.apiErrorParams?.rate_limit_info ?? {};
        const resets = typeof q.resetsAt === 'number' ? q.resetsAt * 1000 : null;
        const prev = openLimit(s);
        if (prev) {
            prev.outcome = 'superseded';
            prev.continuedAt = at;
        }
        s.limits.push({
            id: String(r.uuid ?? `${s.sessionId}:${at}`),
            sessionId: s.sessionId,
            hitAt: at,
            resetsAt: resets,
            limitType: typeof q.rateLimitType === 'string' ? q.rateLimitType : null,
            message: textOf(r.message?.content).trim(),
            cwd: typeof r.cwd === 'string' ? r.cwd : null,
            outcome: 'waiting',
            continuedAt: null,
            continuedVia: null,
            owner: s.owners?.[s.owners.length - 1]?.[1] ?? null,
        });
        return;
    }

    const lim = openLimit(s);
    if (!lim) return;
    if (r.type === 'user') {
        // Hidden records (command caveats, reminders) and slash commands with their output aren't a continuation of
        // the task. If Claude Code continues with a hidden prompt, Claude's answer after it counts instead (below).
        if (r.isMeta) return;
        const text = textOf(r.message?.content).trimStart();
        if (text.startsWith('<command-') || text.startsWith('<local-command')) return;
        const kind = r.origin && typeof r.origin.kind === 'string' ? r.origin.kind : null;
        lim.continuedAt = at;
        if (kind === null || kind === 'human') {
            lim.outcome = 'you';
        } else {
            lim.outcome = 'automatic';
            lim.continuedVia = kind;
        }
    } else if (r.type === 'assistant' && r.message?.model !== '<synthetic>') {
        // Claude answered again without a prompt of the user's in between.
        lim.continuedAt = at;
        lim.outcome = 'automatic';
    }
}

// Reads complete lines from `start` and returns the offset after the last complete line handled, and whether the
// read reached the end. A read that fails partway (the file locked for a moment) still returns how far it got: its
// lines are already counted, and reading them again would count them twice.
export function readLines(file: string, start: number, onLine: (line: Buffer) => void): Promise<{ offset: number; complete: boolean }> {
    return new Promise((resolve, reject) => {
        let committed = start;
        const parts: Buffer[] = [];
        const stream = fs.createReadStream(file, { start, highWaterMark: 1 << 20 });
        stream.on('data', (chunk: Buffer | string) => {
            const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            let from = 0;
            let nl: number;
            while ((nl = buf.indexOf(10, from)) !== -1) {
                let line = buf.subarray(from, nl);
                if (parts.length) {
                    parts.push(line);
                    line = Buffer.concat(parts);
                    parts.length = 0;
                }
                committed += line.length + 1;
                onLine(line);
                from = nl + 1;
            }
            if (from < buf.length) parts.push(Buffer.from(buf.subarray(from)));
        });
        stream.on('error', () => resolve({ offset: committed, complete: false }));
        stream.on('end', () => resolve({ offset: committed, complete: true }));
    });
}

export interface ScanProgress {
    done: number;
    total: number;
}

export class Scanner extends EventEmitter {
    private sessions = new Map<string, SessionFile>();
    private queue: string[] = [];
    private queued = new Set<string>();
    private running = false;
    private watcher: fs.FSWatcher | undefined;
    private poll: NodeJS.Timeout | undefined;
    private disposed = false;
    // The projects folder this scanner reads: the active account's, or the account's it was made for.
    private readonly root: string;
    private saveTimer: NodeJS.Timeout | undefined;
    progress: ScanProgress = { done: 0, total: 0 };
    // When the next full check of every file is due (ms). Changes the watcher sees are read at once anyway.
    nextSweepAt = 0;

    // `home`: an account's Claude Code folder, when it isn't the one Headroom follows (claudeDir.ts).
    constructor(private readonly load: () => unknown, private readonly save: (data: unknown) => void, home?: string) {
        super();
        // The real folder, a linked one (an account sharing Main's chats) resolved: the same chat has the same path
        // whichever account's folder it's read through.
        const dir = projectsDir(home);
        let root = dir;
        try {
            root = fs.realpathSync.native(dir);
        } catch {
            // Not there yet: the sweep watches for it.
        }
        this.root = root;
        // Each reply's cost is worked out when its file is read: a cache made with other prices is read again.
        const cached = load() as { v?: number; prices?: string; sessions?: SessionFile[] } | undefined;
        if (cached?.v === CACHE_VERSION && cached.prices === priceKey() && Array.isArray(cached.sessions)) {
            for (const s of cached.sessions) this.sessions.set(s.file, s);
        }
    }

    all(): SessionFile[] {
        return [...this.sessions.values()];
    }

    start(): void {
        this.sweep();
        // A sweep every minute catches anything the watcher missed.
        this.nextSweepAt = Date.now() + SWEEP_MS;
        this.poll = setInterval(() => {
            this.sweep();
            this.nextSweepAt = Date.now() + SWEEP_MS;
            this.emit('swept');
        }, SWEEP_MS);
    }

    // Watches the projects folder for new lines. A new account's folder has none until its first session, so each
    // sweep tries again until there is one: without the watch, its files would be read only once a minute.
    private watch(): void {
        if (this.watcher || this.disposed) return;
        const dir = this.root;
        try {
            this.watcher = fs.watch(dir, { recursive: true }, (_ev, name) => {
                if (!name) return;
                const rel = name.toString();
                if (!rel.endsWith('.jsonl')) return;
                // A session's own file (<project>/<session>.jsonl) or a subagent's (<project>/<session>/subagents/x.jsonl).
                const parts = rel.split(/[\\/]/);
                if (parts.length === 2 || (parts.length === 4 && parts[2] === 'subagents')) this.enqueue(path.join(dir, rel));
            });
            // The folder deleted, for instance: drop the watch, and the next sweep makes a new one.
            this.watcher.on('error', () => {
                this.watcher?.close();
                this.watcher = undefined;
            });
        } catch {
            // No projects folder yet.
        }
    }

    dispose(): void {
        this.disposed = true;
        this.watcher?.close();
        if (this.poll) clearInterval(this.poll);
        this.flushSave();
    }

    rescan(): void {
        this.sessions.clear();
        this.save(undefined);
        this.emit('changed');
        this.sweep();
    }

    private sweep(): void {
        this.watch();
        let dirs: string[] = [];
        try {
            dirs = fs.readdirSync(this.root);
        } catch {
            return;
        }
        const seen = new Set<string>();
        for (const d of dirs) {
            let names: string[] = [];
            try {
                names = fs.readdirSync(path.join(this.root, d));
            } catch {
                continue;
            }
            const files: string[] = [];
            for (const n of names) {
                if (n.endsWith('.jsonl')) {
                    files.push(path.join(this.root, d, n));
                    continue;
                }
                let subs: string[] = [];
                try {
                    subs = fs.readdirSync(path.join(this.root, d, n, 'subagents'));
                } catch {
                    continue;
                }
                for (const x of subs) if (x.endsWith('.jsonl')) files.push(path.join(this.root, d, n, 'subagents', x));
            }
            for (const f of files) {
                seen.add(f);
                const known = this.sessions.get(f);
                let st: fs.Stats;
                try {
                    st = fs.statSync(f);
                } catch {
                    continue;
                }
                if (!known || known.size !== st.size || known.mtimeMs !== st.mtimeMs) this.enqueue(f);
            }
        }
        let removed = false;
        for (const f of [...this.sessions.keys()]) {
            if (!seen.has(f)) {
                this.sessions.delete(f);
                removed = true;
            }
        }
        if (removed) {
            this.emit('changed');
            this.scheduleSave();
        }
    }

    private enqueue(file: string): void {
        if (this.queued.has(file)) return;
        this.queued.add(file);
        this.queue.push(file);
        this.progress.total++;
        void this.drain();
    }

    private async drain(): Promise<void> {
        if (this.running) return;
        this.running = true;
        this.emit('progress');
        try {
            while (this.queue.length) {
                const file = this.queue.shift()!;
                this.queued.delete(file);
                let changed = false;
                try {
                    changed = await this.update(file);
                } catch {
                    // Unreadable for now (being written, or gone): the next sweep tries again.
                }
                this.progress.done++;
                if (changed) this.emit('changed');
                if (this.progress.done % 20 === 0) this.emit('progress');
            }
        } finally {
            this.running = false;
            this.progress = { done: 0, total: 0 };
            this.emit('progress');
            this.scheduleSave();
        }
    }

    private async update(file: string): Promise<boolean> {
        const st = fs.statSync(file);
        let s = this.sessions.get(file);
        if (s && s.size === st.size && s.mtimeMs === st.mtimeMs) return false;
        if (!s || st.size < s.offset) {
            const isSubagent = path.basename(path.dirname(file)) === 'subagents';
            s = {
                file,
                kind: isSubagent ? 'subagent' : 'session',
                sessionId: isSubagent ? path.basename(path.dirname(path.dirname(file))) : path.basename(file, '.jsonl'),
                size: 0,
                mtimeMs: 0,
                offset: 0,
                aiTitle: null,
                customTitle: null,
                lastPrompt: null,
                limits: [],
                tokens: {},
                pending: null,
                top: {},
                lastModel: null,
                recent: [],
                kinds: {},
                models: {},
                feed: 'prompt',
                lastAt: 0,
                mainAt: 0,
                context: 0,
                cacheTtlMs: 3600_000,
                cwd: null,
                cwds: {},
            };
            this.sessions.set(file, s);
        }
        // turnOpen too: Esc or a tool's result changes whether the chat is running without a reply's tokens.
        const before = JSON.stringify([s.limits, s.aiTitle, s.customTitle, s.turnOpen, s.owners?.length, s.context, s.remote]);
        const tokensBefore = tokenRecords;
        const session = s;
        const read = await readLines(file, s.offset, (line) => handleLine(session, line));
        s.offset = read.offset;
        // Only a complete read marks the file as read up to this size, so the next sweep finishes a failed one.
        if (read.complete) {
            s.size = st.size;
            s.mtimeMs = st.mtimeMs;
        }
        return tokenRecords !== tokensBefore || JSON.stringify([s.limits, s.aiTitle, s.customTitle, s.turnOpen, s.owners?.length, s.context, s.remote]) !== before;
    }

    // At most every 2 minutes, and when the scanner stops. The cache only spares a full read at the next start, so a
    // crash costs re-reading at most 2 minutes of new lines, while saving after every reply would rewrite it (about
    // 0.5 MB here) every few seconds.
    private scheduleSave(): void {
        // A read that ends after dispose (which saved already) mustn't start a timer that outlives the scanner.
        if (this.saveTimer || this.disposed) return;
        this.saveTimer = setTimeout(() => this.flushSave(), SAVE_EVERY_MS);
    }

    private flushSave(): void {
        if (this.saveTimer) clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        this.save({ v: CACHE_VERSION, prices: priceKey(), sessions: this.all() });
    }
}
