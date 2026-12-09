// The auto-continue hook: the installer on a temporary copy of Claude Code's settings, and the hook script itself.
// Never touches the real ~/.claude: CLAUDE_CONFIG_DIR points at a temporary folder for the whole file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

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

test('hook: doesn\'t wait more than 8 hours', () => {
    const r = runHook(stop(session([prompt, limitRecord(Date.now() + 3 * 24 * 3600_000)])));
    assert.equal(r.status, 0);
    assert.match(fs.readFileSync(hook.hookLogPath(), 'utf8'), /wait over 8 hours/);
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
