// Claude Code hook (StopFailure, matcher rate_limit, asyncRewake): continues a session that a usage limit stopped.
//
// Claude Code's own "continue automatically at usage limit" works only in the terminal, not in the VS Code panel.
// Claude Code runs hooks in every session, the panel's included, and an asyncRewake hook that exits with code 2
// wakes Claude even when the session is idle. So this script:
//   1. gives up unless the error is rate_limit and autoContinueAtUsageLimit is on in ~/.claude/settings.json
//      (the switch in Headroom's Limits tab);
//   2. reads the reset time from the limit record in the session's own file (quotaLimits.resetsAt);
//   3. sleeps until 90 seconds after the reset (it gives up on waits over 8 hours, such as a weekly limit);
//   4. gives up if the session went on meanwhile (you typed, or something else continued it);
//   5. otherwise exits with code 2: its message reaches Claude, which continues the task.
// Each step is logged to auto-continue.log beside this script.
// Headroom's switch copies this file to ~/.claude/headroom and adds the hook to ~/.claude/settings.json
// (src/autoContinueHook.ts). It runs on VS Code's own program with ELECTRON_RUN_AS_NODE=1, or on Node.js, so it
// must stay plain Node.js with no dependencies.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MARGIN_MS = Number(process.env.HEADROOM_MARGIN_MS || 90_000);
const MAX_WAIT_MS = 8 * 3600_000;
const LOG = path.join(__dirname, 'auto-continue.log');
const MESSAGE =
    'Your Claude usage limit has reset. Continue the task you were working on when the limit stopped you. ' +
    'If it was already finished, say so briefly.';

function log(line) {
    try {
        fs.appendFileSync(LOG, `${new Date().toISOString()} [${process.pid}] ${line}\n`);
    } catch {
        // Logging is best effort.
    }
}

function readStdin() {
    try {
        return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
    } catch {
        return {};
    }
}

function autoContinueOn() {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    try {
        // A file saved with a byte-order mark (some Windows editors add one) is still JSON.
        const text = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, '');
        return JSON.parse(text).autoContinueAtUsageLimit === true;
    } catch {
        return false;
    }
}

// The tail of the session file as records, newest last (the limit record is among the last lines).
function tailRecords(file, bytes = 4 * 1024 * 1024) {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    if (size > buf.length) lines.shift(); // a partial first line
    const out = [];
    for (const l of lines) {
        if (!l.trim()) continue;
        try {
            out.push(JSON.parse(l));
        } catch {
            // A line still being written.
        }
    }
    return out;
}

function lastLimit(file) {
    const recs = tailRecords(file);
    for (let i = recs.length - 1; i >= 0; i--) {
        const r = recs[i];
        if (r && r.type === 'assistant' && r.error === 'rate_limit') {
            const q = r.quotaLimits || (r.apiErrorParams && r.apiErrorParams.rate_limit_info) || {};
            if (typeof q.resetsAt === 'number') return { uuid: r.uuid, resetsAt: q.resetsAt * 1000, type: q.rateLimitType };
        }
    }
    return null;
}

function textOf(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join(' ');
    return '';
}

// A slash command and its output (such as /usage while waiting) are saved as user records, but don't take the task on.
function isCommand(r) {
    const text = textOf(r.message && r.message.content).trimStart();
    return text.startsWith('<command-') || text.startsWith('<local-command');
}

// Whether the session went on after the limit record: a message of the user's or a reply from Claude. The same rule
// as Headroom's Limits tab (src/scanner.ts).
function continuedSince(file, uuid) {
    const recs = tailRecords(file);
    const at = recs.findIndex((r) => r && r.uuid === uuid);
    if (at === -1) return true; // the record scrolled out of the tail: plenty happened since
    return recs.slice(at + 1).some(
        (r) =>
            r &&
            !r.isSidechain &&
            ((r.type === 'user' && !r.isMeta && !isCommand(r)) || (r.type === 'assistant' && r.message && r.message.model !== '<synthetic>')),
    );
}

async function main() {
    const input = readStdin();
    const file = input.transcript_path;
    log(`start: event=${input.hook_event_name} error=${input.error} session=${input.session_id}`);
    if (input.error && input.error !== 'rate_limit') return log('not a usage limit: nothing to do');
    if (!autoContinueOn()) return log('autoContinueAtUsageLimit is off: nothing to do');
    if (!file || !fs.existsSync(file)) return log(`no session file (${file}): nothing to do`);
    const limit = lastLimit(file);
    if (!limit) return log('no limit record with a reset time in the session file: nothing to do');
    const wait = Math.max(0, limit.resetsAt + MARGIN_MS - Date.now());
    log(`limit ${limit.type} resets ${new Date(limit.resetsAt).toISOString()}; waking in ${Math.round(wait / 60_000)} min`);
    if (wait > MAX_WAIT_MS) return log('wait over 8 hours (a weekly limit?): not waiting');
    await new Promise((r) => setTimeout(r, wait));
    if (!autoContinueOn()) return log('autoContinueAtUsageLimit was turned off meanwhile: not waking');
    if (continuedSince(file, limit.uuid)) return log('the session already went on: not waking');
    log('waking Claude');
    process.stderr.write(MESSAGE);
    process.exit(2);
}

main().catch((e) => log(`error: ${e && e.stack ? e.stack : e}`));
