// The auto-continue hook: the installer on a temporary copy of Claude Code's settings, and the hook script itself.
// Never touches the real ~/.claude: CLAUDE_CONFIG_DIR points at a temporary folder for the whole file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const hook = require('../out/autoContinueHook');

const SOURCE = path.join(__dirname, '..', 'hook', 'auto-continue.js');
const SETTINGS = path.join(dir, 'settings.json');
const read = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const write = (data) => fs.writeFileSync(SETTINGS, typeof data === 'string' ? data : JSON.stringify(data));
const ourGroups = (s, event = 'StopFailure') => (s.hooks?.[event] ?? []).filter((g) => JSON.stringify(g).includes('auto-continue.js'));
const OTHER = { type: 'command', command: 'echo', args: ['other'] };

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('finds a program that runs the script', () => {
    assert.ok(hook.findRuntime(), 'this program (Node.js, or VS Code with ELECTRON_RUN_AS_NODE) should do');
});

test('install adds one entry and keeps everything else', () => {
    write({ model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER] }], StopFailure: [{ matcher: 'server_error', hooks: [OTHER] }] } });
    hook.installHook(SOURCE);
    const s = read();
    assert.equal(s.model, 'opus');
    assert.deepEqual(s.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [OTHER] }]);
    assert.equal(s.hooks.StopFailure.length, 2);
    const [ours] = ourGroups(s);
    assert.equal(ours.matcher, 'rate_limit');
    assert.equal(ours.hooks[0].asyncRewake, true);
    assert.ok(ours.hooks[0].timeout > 8 * 3600, 'the timeout outlasts the 8-hour wait');
    assert.ok(fs.existsSync(hook.hookScriptPath()));
    assert.deepEqual(hook.hookStatus(), { installed: true });
    // The same script also runs when a session is opened again, to take a wait over after VS Code restarts.
    const [resume] = ourGroups(s, 'SessionStart');
    assert.equal(resume.matcher, 'resume');
    assert.deepEqual(resume.hooks[0], ours.hooks[0]);
});

test('installing again replaces the entry rather than adding a second', () => {
    hook.installHook(SOURCE);
    assert.equal(ourGroups(read()).length, 1);
});

test('refresh changes nothing when the hook is current', () => {
    const before = fs.readFileSync(SETTINGS, 'utf8');
    hook.refreshHook(SOURCE);
    assert.equal(fs.readFileSync(SETTINGS, 'utf8'), before);
});

test('refresh replaces the old hand-installed entry', () => {
    write({ hooks: { StopFailure: [{ matcher: 'rate_limit', hooks: [{ type: 'command', command: 'node', args: ['C:/x/.claude/tools/headroom-auto-continue.js'], asyncRewake: true, timeout: 30000 }] }] } });
    hook.refreshHook(SOURCE);
    const groups = ourGroups(read());
    assert.equal(groups.length, 1);
    assert.ok(!JSON.stringify(groups).includes('C:/x/'), 'points at the copied script now');
});

test('refresh adds the reopened-session entry to a hook installed before it existed', () => {
    const s = read();
    delete s.hooks.SessionStart;
    write(s);
    hook.refreshHook(SOURCE);
    assert.equal(ourGroups(read(), 'SessionStart').length, 1);
    assert.equal(ourGroups(read()).length, 1);
});

test('refresh points the hook at a working program when its program is gone', () => {
    const s = read();
    const entry = ourGroups(s)[0].hooks[0];
    entry.args = entry.args.map((a) => a.split(hook.findRuntime()).join(path.join(dir, 'gone', 'Code.exe')));
    write(s);
    assert.ok(hook.hookStatus().problem, 'the status says the program is missing');
    hook.refreshHook(SOURCE);
    assert.deepEqual(hook.hookStatus(), { installed: true });
});

test('refresh does nothing when the hook isn\'t installed', () => {
    write({ model: 'opus' });
    hook.refreshHook(SOURCE);
    assert.deepEqual(read(), { model: 'opus' });
});

test('remove takes out only our entry, and empty groups and objects with it', () => {
    write({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER] }] } });
    hook.installHook(SOURCE);
    hook.removeHook();
    assert.deepEqual(read(), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER] }] } });
    write('{"model":"opus"}');
    hook.installHook(SOURCE);
    hook.removeHook();
    assert.deepEqual(read(), { model: 'opus' });
});

test('a settings file that isn\'t plain JSON is left alone', () => {
    const text = '{\n  // a comment\n  "model": "opus"\n}\n';
    write(text);
    assert.throws(() => hook.installHook(SOURCE));
    assert.equal(fs.readFileSync(SETTINGS, 'utf8'), text);
});

test('the uninstall script removes the entry and the folder', () => {
    write({ model: 'opus' });
    hook.installHook(SOURCE);
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'out', 'uninstall.js')], { env: process.env });
    assert.equal(r.status, 0);
    assert.deepEqual(read(), { model: 'opus' });
    assert.ok(!fs.existsSync(hook.hookDir()));
});

test("uninstalling removes the hook from every account's folder it was installed in", () => {
    const { setActiveConfigDir } = require('../out/claudeDir');
    const other = path.join(dir, 'other-account');
    write({ model: 'opus' });
    hook.installHook(SOURCE);
    setActiveConfigDir(other);
    try {
        hook.installHook(SOURCE);
        assert.equal(ourGroups(JSON.parse(fs.readFileSync(path.join(other, 'settings.json'), 'utf8'))).length, 1);
    } finally {
        setActiveConfigDir(null);
    }
    assert.deepEqual(hook.hookFolders().map((d) => path.resolve(d)), [path.resolve(other)], 'the other account is recorded');
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'out', 'uninstall.js')], { env: process.env });
    assert.equal(r.status, 0);
    assert.deepEqual(read(), { model: 'opus' });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(other, 'settings.json'), 'utf8')), {}, "the other account's entries are gone too");
    assert.ok(!fs.existsSync(path.join(other, 'headroom')));
    assert.ok(!fs.existsSync(hook.hookDir()));
});

// ---- The hook script, run the way Claude Code runs the installed entry ----

function session(records) {
    const file = path.join(dir, `session-${Math.random().toString(36).slice(2)}.jsonl`);
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return file;
}
const limitRecord = (resetsAt) => ({ type: 'assistant', uuid: 'a1', error: 'rate_limit', isApiErrorMessage: true, quotaLimits: { resetsAt: Math.floor(resetsAt / 1000), rateLimitType: 'five_hour' }, message: { model: '<synthetic>' } });
const prompt = { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } };

function runHook(input, autoContinue = true, env = {}) {
    write({ autoContinueAtUsageLimit: autoContinue });
    hook.installHook(SOURCE);
    const entry = ourGroups(read())[0].hooks[0];
    return spawnSync(entry.command, entry.args, { input: JSON.stringify(input), encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } });
}
const stop = (file) => ({ hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 'test', transcript_path: file });
const reopened = (file, source = 'resume') => ({ hook_event_name: 'SessionStart', source, session_id: 'test', transcript_path: file });
const lastLog = () => fs.readFileSync(hook.hookLogPath(), 'utf8').trim().split(String.fromCharCode(10)).pop();

test('hook: wakes Claude (exit 2) once the limit has reset', () => {
    const r = runHook(stop(session([prompt, limitRecord(Date.now() - 2 * 60_000)])));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage limit has reset/);
});

test('hook: reads a settings file saved with a byte-order mark', () => {
    write({ autoContinueAtUsageLimit: true });
    hook.installHook(SOURCE);
    const entry = ourGroups(read())[0].hooks[0];
    fs.writeFileSync(SETTINGS, '﻿' + fs.readFileSync(SETTINGS, 'utf8'));
    const input = stop(session([prompt, limitRecord(Date.now() - 2 * 60_000)]));
    const r = spawnSync(entry.command, entry.args, { input: JSON.stringify(input), encoding: 'utf8', timeout: 60_000, env: process.env });
    assert.equal(r.status, 2, 'it still wakes Claude');
});

test('hook: stays quiet when the switch is off', () => {
    const r = runHook(stop(session([prompt, limitRecord(Date.now() - 2 * 60_000)])), false);
    assert.equal(r.status, 0);
});

test('hook: stays quiet when the session already went on', () => {
    const r = runHook(stop(session([prompt, limitRecord(Date.now() - 2 * 60_000), { type: 'user', uuid: 'u2', message: { role: 'user', content: 'go on' } }])));
    assert.equal(r.status, 0);
});

test("hook: a slash command while waiting (such as /usage) doesn't count as going on", () => {
    const command = { type: 'user', uuid: 'u3', message: { role: 'user', content: '<command-name>/usage</command-name>' } };
    const output = { type: 'user', uuid: 'u4', message: { role: 'user', content: '<local-command-stdout>Current session: 3% used</local-command-stdout>' } };
    const r = runHook(stop(session([prompt, limitRecord(Date.now() - 2 * 60_000), command, output])));
    assert.equal(r.status, 2);
});

// A short "8 hours" and a fast check, so the waits below take a second or two.
const QUICK = { HEADROOM_MAX_WAIT_MS: '1500', HEADROOM_CHECK_MS: '200' };
const CLAUDE_JSON = path.join(dir, '.claude.json');
// A stop `ago` ms ago, of `type`, resetting in `left` ms; and saved usage figures fetched `fetchedAgo` ms ago.
const stopRecord = (type, ago, left) => ({ ...limitRecord(Date.now() + left), timestamp: new Date(Date.now() - ago).toISOString(), quotaLimits: { resetsAt: Math.floor((Date.now() + left) / 1000), rateLimitType: type } });
const figures = (fetchedAgo, fiveHour, weekly) =>
    JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now() - fetchedAgo, utilization: { five_hour: { utilization: Math.ceil(fiveHour), utilization_precise: fiveHour }, seven_day: { utilization: Math.ceil(weekly), utilization_precise: weekly } } } });
const DAY_MS = 24 * 3600_000;

test("hook: doesn't wait more than 8 hours for a reset, only for an early one", () => {
    fs.rmSync(CLAUDE_JSON, { force: true });
    const r = runHook(stop(session([prompt, stopRecord('seven_day', 60_000, 3 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 0);
    const log = fs.readFileSync(hook.hookLogPath(), 'utf8');
    assert.match(log, /wait over 8 hours/);
    assert.match(lastLog(), /no early reset within 8 hours/);
});

test('hook: a weekly limit reset early (a free reset) wakes Claude at once', () => {
    // As on 2026-12-10: stopped at 100%, and five minutes later the figures said 0.7%, with the same reset time.
    fs.writeFileSync(CLAUDE_JSON, figures(60_000, 6.4, 0.7));
    const r = runHook(stop(session([prompt, stopRecord('seven_day', 5 * 60_000, 2 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 2);
    assert.match(fs.readFileSync(hook.hookLogPath(), 'utf8'), /was reset early/);
});

test('hook: an early reset that comes while it waits wakes Claude then', () => {
    fs.writeFileSync(CLAUDE_JSON, figures(10 * 60_000, 8, 100)); // from before the stop
    const later = figures(0, 6.4, 0.7);
    spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(CLAUDE_JSON)}, ${JSON.stringify(later)}), 600)`]);
    const r = runHook(stop(session([prompt, stopRecord('seven_day', 60_000, 2 * DAY_MS)])), true, { ...QUICK, HEADROOM_MAX_WAIT_MS: '20000' });
    assert.equal(r.status, 2);
    assert.match(lastLog(), /waking Claude/);
});

test('hook: a session reopened after an early reset is woken only if its stop was recent', () => {
    // When the reset came isn't known, only that it was after the stop.
    fs.writeFileSync(CLAUDE_JSON, figures(30_000, 6.4, 0.7));
    let r = runHook(reopened(session([prompt, stopRecord('seven_day', 10 * 60_000, 2 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 2, 'stopped 10 minutes ago: woken');
    r = runHook(reopened(session([prompt, stopRecord('seven_day', DAY_MS, DAY_MS)])), true, QUICK);
    assert.equal(r.status, 0, 'stopped a day ago: left to you');
    assert.match(lastLog(), /left to you/);
    fs.rmSync(CLAUDE_JSON, { force: true });
});

test('hook: wakes once per early reset; a run for a retry that hits the limit again goes', () => {
    fs.writeFileSync(CLAUDE_JSON, figures(30_000, 6.4, 0.7));
    const first = stopRecord('seven_day', 5 * 60_000, 2 * DAY_MS);
    const file = session([prompt, first]);
    assert.equal(runHook(stop(file), true, QUICK).status, 2, 'the first early wake');
    // It hit the limit again (the figures misread), with the same reset time: the same low figures don't wake it twice.
    fs.appendFileSync(file, JSON.stringify({ ...first, uuid: 'a2', timestamp: new Date(Date.now() - 60_000).toISOString() }) + '\n');
    const r = runHook(stop(file), true, QUICK);
    assert.equal(r.status, 0);
    assert.match(lastLog(), /already woken once for an early reset/);
    fs.rmSync(CLAUDE_JSON, { force: true });
});

test('hook: a run watching for an early reset stops when the session goes on (a retry starts its own run)', () => {
    fs.rmSync(CLAUDE_JSON, { force: true });
    const file = session([prompt, stopRecord('seven_day', 60_000, 3 * DAY_MS)]);
    const typed = JSON.stringify({ type: 'user', uuid: 'u9', message: { role: 'user', content: 'continue' } });
    spawn(process.execPath, ['-e', `setTimeout(() => require('fs').appendFileSync(${JSON.stringify(file)}, ${JSON.stringify(typed + '\n')}), 500)`]);
    const started = Date.now();
    const r = runHook(stop(file), true, { ...QUICK, HEADROOM_MAX_WAIT_MS: '30000' });
    assert.equal(r.status, 0);
    assert.match(lastLog(), /went on while waiting/);
    assert.ok(Date.now() - started < 20_000, "it didn't sit out the watch");
});

test('hook: a reopened session whose early reset shows up only while it watches is still left to you after 30 minutes', () => {
    // At the start the saved figures are old (100%, from before the reopening); the fresh ones arrive a moment later.
    fs.writeFileSync(CLAUDE_JSON, figures(DAY_MS - 60_000, 5, 100));
    const later = figures(0, 6.4, 0.7);
    spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(CLAUDE_JSON)}, ${JSON.stringify(later)}), 500)`]);
    const r = runHook(reopened(session([prompt, stopRecord('seven_day', DAY_MS, DAY_MS)])), true, { ...QUICK, HEADROOM_MAX_WAIT_MS: '20000' });
    assert.equal(r.status, 0);
    assert.match(lastLog(), /left to you/);
    fs.rmSync(CLAUDE_JSON, { force: true });
});

test('hook: a reopened session whose early reset comes while it waits is woken, even an hour after its stop', () => {
    // Stopped an hour ago, reopened now; the figures at the start are fresh (still 100%), so the reset comes after.
    fs.writeFileSync(CLAUDE_JSON, figures(2 * 60_000, 100, 40));
    const later = figures(0, 2, 40);
    spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(CLAUDE_JSON)}, ${JSON.stringify(later)}), 500)`]);
    const r = runHook(reopened(session([prompt, stopRecord('five_hour', 3600_000, 2 * 3600_000)])), true, { ...QUICK, HEADROOM_MAX_WAIT_MS: '20000' });
    assert.equal(r.status, 2);
    assert.match(lastLog(), /waking Claude/);
    fs.rmSync(CLAUDE_JSON, { force: true });
});

test("hook: figures from before the stop, or still near 100%, aren't an early reset", () => {
    fs.writeFileSync(CLAUDE_JSON, figures(10 * 60_000, 2, 0.7)); // fetched before the stop: they can lag it
    let r = runHook(stop(session([prompt, stopRecord('seven_day', 60_000, 2 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 0, 'old figures');
    fs.writeFileSync(CLAUDE_JSON, figures(30_000, 2, 99.6));
    r = runHook(stop(session([prompt, stopRecord('seven_day', 60_000, 2 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 0, '99.6% is the limit, not a reset');
    fs.writeFileSync(CLAUDE_JSON, figures(30_000, 3, 100));
    r = runHook(stop(session([prompt, stopRecord('seven_day', 60_000, 2 * DAY_MS)])), true, QUICK);
    assert.equal(r.status, 0, "the 5-hour window's low figure says nothing about the weekly limit");
    fs.rmSync(CLAUDE_JSON, { force: true });
});

test('hook: ignores other errors', () => {
    const r = runHook({ ...stop(session([prompt])), error: 'server_error' });
    assert.equal(r.status, 0);
});

test('hook: a session reopened after VS Code restarts is woken once its limit has reset', () => {
    const r = runHook(reopened(session([prompt, limitRecord(Date.now() - 2 * 60_000)])));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage limit has reset/);
});

test('hook: a reopened session with no limit waiting is left alone', () => {
    const answered = session([prompt, limitRecord(Date.now() - 2 * 60_000), { type: 'user', uuid: 'u2', message: { role: 'user', content: 'go on' } }]);
    assert.equal(runHook(reopened(answered)).status, 0);
    assert.match(lastLog(), /went on after its last limit/);
    assert.equal(runHook(reopened(session([prompt]))).status, 0);
    assert.equal(runHook(reopened(session([prompt, limitRecord(Date.now() - 2 * 60_000)]), 'startup')).status, 0, 'only a reopened session');
});

test('hook: a session reopened long after its reset is left to you', () => {
    assert.equal(runHook(reopened(session([prompt, limitRecord(Date.now() - 40 * 60_000)]))).status, 0);
    assert.match(lastLog(), /over 30 minutes after the reset/);
});

test("hook: doesn't wake when the Claude Code process that started it has closed", () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const r = runHook(stop(session([prompt, limitRecord(Date.now() - 2 * 60_000)])), true, { HEADROOM_CLAUDE_PID: String(gone) });
    assert.equal(r.status, 0);
    assert.match(lastLog(), /closed while waiting/);
});

test('hook: two runs for the same limit wake the session once', () => {
    const file = session([prompt, limitRecord(Date.now() - 2 * 60_000)]);
    assert.equal(runHook(stop(file)).status, 2);
    assert.equal(runHook(reopened(file)).status, 0);
    assert.match(lastLog(), /already woke the session/);
});

test("the hook goes back into every account's folder it was taken out of, and only there", () => {
    const { setActiveConfigDir } = require('../out/claudeDir');
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-other-'));
    try {
        write({});
        hook.installHook(SOURCE);
        setActiveConfigDir(other);
        hook.installHook(SOURCE);
        setActiveConfigDir(null);
        assert.deepEqual(hook.hookedFolders().map((d) => path.resolve(d)), [path.resolve(dir), path.resolve(other)]);

        // What the old copy's uninstall script did: the hook out of both folders, the list of folders gone too.
        hook.removeHook();
        setActiveConfigDir(other);
        hook.removeHook();
        setActiveConfigDir(null);
        fs.rmSync(hook.hookFoldersFile(), { force: true });
        assert.deepEqual(hook.hookedFolders(), []);

        const gone = path.join(other, 'no-such-account');
        assert.deepEqual(hook.restoreHooks([dir, other, gone], SOURCE), [dir, other]);
        assert.equal(ourGroups(read()).length, 1);
        assert.equal(ourGroups(JSON.parse(fs.readFileSync(path.join(other, 'settings.json'), 'utf8'))).length, 1);
        assert.ok(!fs.existsSync(gone), "a folder that's gone isn't made again");
        assert.deepEqual(hook.restoreHooks([dir, other], SOURCE), [], 'already back: nothing to do');
        assert.equal(require('../out/claudeDir').claudeHome(), dir, 'the active folder is the one before');
    } finally {
        setActiveConfigDir(null);
        hook.removeHook();
        fs.rmSync(other, { recursive: true, force: true });
    }
});
