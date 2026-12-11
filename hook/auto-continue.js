// Claude Code hook (asyncRewake): continues a session that a usage limit stopped. Headroom installs it twice:
//   StopFailure, matcher rate_limit: when the limit stops the session;
//   SessionStart, matcher resume: when a session is opened again, for instance after VS Code restarts. The Claude
//   Code process that hit the limit is gone then, and with it the first hook's way to wake the session, so the
//   session's new process takes the wait over.
//
// Claude Code's own "continue automatically at usage limit" works only in the terminal, not in the VS Code panel.
// Claude Code runs hooks in every session, the panel's included, and an asyncRewake hook that exits with code 2
// wakes Claude even when the session is idle. So this script:
//   1. gives up unless the error is rate_limit and autoContinueAtUsageLimit is on in ~/.claude/settings.json
//      (the switch in Headroom's Limits tab);
//   2. reads the last limit record in the session's own file, and gives up if the session went on after it (or, on
//      a reopened session, if the reset was more than 30 minutes ago);
//   3. sleeps until 90 seconds after the reset, and gives up early if the Claude Code process that started it goes
//      away. Every minute it also looks for an early reset (a free reset): usage figures in ~/.claude.json fetched
//      after the stop that show the limit well under 100% (Headroom's liftedAt rule, src/usageMath.ts). For a reset
//      over 8 hours away, such as a weekly limit's, it only watches for an early reset, for up to 8 hours;
//   4. gives up if the session went on meanwhile (you typed, or something else continued it), or another copy of
//      this hook already woke it for this limit;
//   5. otherwise exits with code 2: its message reaches Claude, which continues the task.
// Each step is logged to auto-continue.log beside this script.
// Headroom's switch copies this file to ~/.claude/headroom and adds the hook to ~/.claude/settings.json
// (src/autoContinueHook.ts). It runs on VS Code's own program with ELECTRON_RUN_AS_NODE=1, or on Node.js, so it
// must stay plain Node.js with no dependencies.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const MARGIN_MS = Number(process.env.HEADROOM_MARGIN_MS || 90_000);
// HEADROOM_MAX_WAIT_MS and HEADROOM_CHECK_MS are for tests.
const MAX_WAIT_MS = Number(process.env.HEADROOM_MAX_WAIT_MS || 8 * 3600_000);
// An early reset shows as the limit's figure under this percentage (LIFT_BELOW_PERCENT in src/usageMath.ts).
const LIFT_BELOW_PERCENT = 90;
// A session opened again later than this after its reset is left to you (and Headroom's reminder).
const RESUME_LATE_MS = 30 * 60_000;
// How often the wait checks that Claude Code is still there.
const CHECK_MS = Number(process.env.HEADROOM_CHECK_MS || 60_000);
// Markers of the limits already woken, so two copies of the hook don't both wake the same one.
const WOKEN = path.join(__dirname, 'woken');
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
            if (typeof q.resetsAt === 'number') return { uuid: r.uuid, hitAt: Date.parse(r.timestamp) || 0, resetsAt: q.resetsAt * 1000, type: q.rateLimitType };
        }
    }
    return null;
}

// The account's ~/.claude.json, where Claude Code saves the usage figures. The same rule as configFileOf in
// src/claudeDir.ts, written out here because this script can't import it (it runs on its own, with no dependencies).
function claudeJson() {
    const dir = process.env.CLAUDE_CONFIG_DIR;
    return dir ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
}

// When the limit was reset early, or null: the saved figures were fetched after the stop and before its reset, and
// show its window under LIFT_BELOW_PERCENT. The same rule as liftedAt in src/usageMath.ts.
// The saved usage figures (cachedUsageUtilization), or null: no file, or one being written.
function savedFigures() {
    try {
        return JSON.parse(fs.readFileSync(claudeJson(), 'utf8')).cachedUsageUtilization || null;
    } catch {
        return null;
    }
}
function liftedAt(limit, c = savedFigures()) {
    try {
        const at = c && c.fetchedAtMs;
        if (typeof at !== 'number' || !limit.hitAt || at <= limit.hitAt || at >= limit.resetsAt) return null;
        const u = c.utilization || {};
        const w = limit.type === 'five_hour' ? u.five_hour : limit.type === 'seven_day' || limit.type === 'seven_day_overage_included' ? u.seven_day : null;
        const used = w && (typeof w.utilization_precise === 'number' ? w.utilization_precise : w.utilization);
        return typeof used === 'number' && used < LIFT_BELOW_PERCENT ? at : null;
    } catch {
        return null; // figures of another form: no early reset seen
    }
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

// The Claude Code process this hook runs for. Exec-form hooks are started without a shell: on macOS and Linux
// /usr/bin/env runs this script in its own place, so the parent is Claude Code; on Windows PowerShell runs it, so it's
// the parent's parent. null when that can't be found (the wait then doesn't check). HEADROOM_CLAUDE_PID is for tests.
function claudePid() {
    if (process.env.HEADROOM_CLAUDE_PID) return Number(process.env.HEADROOM_CLAUDE_PID);
    if (process.platform !== 'win32') return process.ppid;
    try {
        const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${process.ppid}").ParentProcessId`], {
            encoding: 'utf8',
            timeout: 20_000,
            windowsHide: true,
        });
        const pid = Number(r.stdout.trim());
        return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
        return null;
    }
}

function alive(pid) {
    if (pid === null) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

// Sleeps until `until`, waking every CHECK_MS to see that Claude Code is still there, whether the session went on
// (a retry that hit the limit again starts its own run, so this one isn't needed), and whether the limit was reset
// early. 'time' at `until`, 'early' on an early reset, 'gone' when Claude Code went away, 'went-on'.
async function waitWhileAlive(until, pid, file, limit, watchEarly = true) {
    for (;;) {
        if (!alive(pid)) return 'gone';
        if (continuedSince(file, limit.uuid)) return 'went-on';
        if (watchEarly && liftedAt(limit) !== null) return 'early';
        const left = until - Date.now();
        if (left <= 0) return 'time';
        await new Promise((r) => setTimeout(r, Math.min(left, CHECK_MS)));
    }
}

// Claims the one early wake for a limit window (by its reset time) in this session: false when a run already woke it
// early, so a misread of the figures can't wake it again and again. Kept beside the wake markers.
function claimEarly(file, resetsAt) {
    return claimWake(file, `early:${resetsAt}`);
}

// Claims the wake for this limit in this session: true for the first copy of the hook only. Old markers go.
// Only the marker's own EEXIST means another run woke it: anything else that goes wrong lets the wake go ahead. (Runs
// for several sessions stopped by the same limit wake at the same moment, so they can race to make the folder, or to
// delete an old marker.)
function claimWake(file, uuid) {
    try {
        // Not recursive: when Headroom was uninstalled while this run waited, its folder is gone and stays gone (the
        // error lets the wake go ahead).
        fs.mkdirSync(WOKEN);
    } catch (e) {
        if (e.code !== 'EEXIST') return true;
    }
    let names = [];
    try {
        names = fs.readdirSync(WOKEN);
    } catch {
        // Old markers stay for the next run.
    }
    for (const name of names) {
        try {
            const m = path.join(WOKEN, name);
            if (Date.now() - fs.statSync(m).mtimeMs > 8 * 24 * 3600_000) fs.rmSync(m, { force: true });
        } catch {
            // Another run deleted it first.
        }
    }
    try {
        const key = crypto.createHash('sha1').update(`${file}\n${uuid}`).digest('hex');
        fs.closeSync(fs.openSync(path.join(WOKEN, key), 'wx'));
        return true;
    } catch (e) {
        return e.code !== 'EEXIST'; // a marker that can't be written doesn't stop the wake
    }
}

async function main() {
    const startedAt = Date.now();
    const input = readStdin();
    const file = input.transcript_path;
    const resumed = input.hook_event_name === 'SessionStart';
    log(`start: event=${input.hook_event_name}${resumed ? ` source=${input.source}` : ` error=${input.error}`} session=${input.session_id}`);
    if (input.error && input.error !== 'rate_limit') return log('not a usage limit: nothing to do');
    if (resumed && input.source !== 'resume') return log('not a reopened session: nothing to do');
    if (!autoContinueOn()) return log('autoContinueAtUsageLimit is off: nothing to do');
    if (!file || !fs.existsSync(file)) return log(`no session file (${file}): nothing to do`);
    const limit = lastLimit(file);
    if (!limit) return log('no limit record with a reset time in the session file: nothing to do');
    if (continuedSince(file, limit.uuid)) return log('the session went on after its last limit: nothing to do');
    // Reset early already (seen when a reopened session takes the wait over): that counts as the reset. When it came
    // isn't known (each fetch of the figures has a new time), only that it was after the stop: so a session reopened
    // over 30 minutes after its stop is left to you, as one reopened that long after a reset.
    const figures = savedFigures();
    const early = liftedAt(limit, figures);
    // A lift found later came after these figures (and after the stop).
    const figuresAt = figures && typeof figures.fetchedAtMs === 'number' ? figures.fetchedAtMs : 0;
    if (resumed && early !== null && Date.now() - limit.hitAt > RESUME_LATE_MS) return log('reopened over 30 minutes after the stop, and the limit was reset early at some point since: left to you');
    if (resumed && early === null && Date.now() - limit.resetsAt > RESUME_LATE_MS) return log('reopened over 30 minutes after the reset: left to you');
    const wait = early !== null ? 0 : Math.max(0, limit.resetsAt + MARGIN_MS - Date.now());
    log(early !== null ? `limit ${limit.type} was reset early at ${new Date(early).toISOString()}: waking now` : `limit ${limit.type} resets ${new Date(limit.resetsAt).toISOString()}; waking in ${Math.round(wait / 60_000)} min`);
    // Over 8 hours (a weekly limit): only an early reset can come in time, so watch for one that long.
    const tooLong = wait > MAX_WAIT_MS;
    if (tooLong) log('wait over 8 hours (a weekly limit?): watching for an early reset for up to 8 hours');
    const pid = claudePid();
    // Without Claude Code's process the wait can't tell when it closes: for a reset it waits anyway, as before, but an
    // 8-hour watch that may come to nothing isn't worth leaving running.
    if (tooLong && pid === null) return log("Claude Code's process can't be found, so not watching 8 hours for an early reset");
    log(`watching Claude Code (process ${pid === null ? 'unknown' : pid}) while waiting`);
    const gone = () => log(`Claude Code (process ${pid}) closed while waiting, so this run can't wake the session. When it's opened again, the hook takes the wait over.`);
    let how = await waitWhileAlive(Date.now() + Math.min(wait, MAX_WAIT_MS), pid, file, limit);
    if (how === 'went-on') return log('the session went on while waiting: not waking');
    if (how === 'gone') return gone();
    if (how === 'time' && tooLong) return log('no early reset within 8 hours: not waking');
    // A reopened session found reset early only now: the reset came after the stop and after the figures this run
    // started with. When both are over 30 minutes before the session was reopened (stale figures), it may have come
    // long before, so it's left to you, as at the start. Otherwise it came while the session was open: it wakes.
    if (how === 'early' && resumed && startedAt - Math.max(limit.hitAt, figuresAt) > RESUME_LATE_MS) return log('reopened over 30 minutes after the stop, and the limit was reset early at some point since: left to you');
    if (!autoContinueOn()) return log('autoContinueAtUsageLimit was turned off meanwhile: not waking');
    if (continuedSince(file, limit.uuid)) return log('the session already went on: not waking');
    if (how === 'early' || early !== null) {
        // One early wake per limit window (its reset time): if it hit the limit again (the figures misread), the next
        // run would see the same figures and wake it again and again. After that, only the real reset wakes it.
        if (claimEarly(file, limit.resetsAt)) {
            log('the limit was reset early');
        } else {
            // The whole run stays within 8 hours from its start, the time Claude Code gives the hook (HOOK_TIMEOUT in
            // src/autoContinueHook.ts), counting the watch so far.
            if (limit.resetsAt + MARGIN_MS - startedAt > MAX_WAIT_MS) return log('already woken once for an early reset of this limit, and the real reset is over 8 hours from when this run started: not waking');
            log('already woken once for an early reset of this limit: waiting for the real reset');
            how = await waitWhileAlive(Math.max(Date.now(), limit.resetsAt + MARGIN_MS), pid, file, limit, false);
            if (how === 'went-on') return log('the session went on while waiting: not waking');
            if (how === 'gone') return gone();
            if (!autoContinueOn()) return log('autoContinueAtUsageLimit was turned off meanwhile: not waking');
        }
    }
    if (!claimWake(file, limit.uuid)) return log('another run of this hook already woke the session for this limit: not waking');
    log('waking Claude');
    process.stderr.write(MESSAGE);
    process.exit(2);
}

main().catch((e) => log(`error: ${e && e.stack ? e.stack : e}`));
