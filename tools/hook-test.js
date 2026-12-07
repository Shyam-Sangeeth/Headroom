// Tests the auto-continue hook's installer on a copy of Claude Code's settings. Run it on VS Code's own program,
// as the extension does:
//   ELECTRON_RUN_AS_NODE=1 "C:/Program Files/Microsoft VS Code/Code.exe" tools/hook-test.js
// It never touches the real ~/.claude: CLAUDE_CONFIG_DIR points at a temporary folder.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-hook-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const hook = require('../out/autoContinueHook');
const source = path.join(__dirname, '..', 'hook', 'auto-continue.js');
const settingsFile = path.join(dir, 'settings.json');
const read = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
let failed = 0;
const check = (ok, what) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failed++;
};

// The hand-installed form, beside hooks that aren't ours.
const other = { type: 'command', command: 'echo', args: ['other'] };
fs.writeFileSync(
    settingsFile,
    JSON.stringify({
        effortLevel: 'high',
        autoContinueAtUsageLimit: true,
        hooks: {
            PreToolUse: [{ matcher: 'Bash', hooks: [other] }],
            StopFailure: [
                { matcher: 'rate_limit', hooks: [{ type: 'command', command: 'node', args: ['C:/x/.claude/tools/headroom-auto-continue.js'], asyncRewake: true, timeout: 30000 }] },
                { matcher: 'server_error', hooks: [other] },
            ],
        },
    }),
);

console.log('runtime:', hook.findRuntime());
hook.refreshHook(source);
let s = read();
const ours = s.hooks.StopFailure.find((g) => g.matcher === 'rate_limit');
check(s.hooks.StopFailure.length === 2 && ours && ours.hooks.length === 1, 'refresh replaces the hand-installed entry, keeps the other StopFailure group');
check(JSON.stringify(ours.hooks[0]).includes('headroom') && !JSON.stringify(ours.hooks[0]).includes('C:/x/'), 'the new entry runs the copied script');
check(s.hooks.PreToolUse[0].hooks[0].command === 'echo' && s.effortLevel === 'high', 'other settings are kept');
check(fs.existsSync(hook.hookScriptPath()), 'script copied to ' + hook.hookScriptPath());
check(hook.hookStatus().installed && !hook.hookStatus().problem, 'status: installed, no problem');
console.log(JSON.stringify(ours.hooks[0], null, 1));

const before = fs.readFileSync(settingsFile, 'utf8');
hook.refreshHook(source);
check(fs.readFileSync(settingsFile, 'utf8') === before, 'a second refresh changes nothing');

// Run the entry the way Claude Code does (command + args, no shell), for a limit that reset 2 minutes ago.
const transcript = path.join(dir, 'session.jsonl');
const resetsAt = Math.floor(Date.now() / 1000) - 120;
fs.writeFileSync(
    transcript,
    [
        { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } },
        { type: 'assistant', uuid: 'a1', error: 'rate_limit', isApiErrorMessage: true, quotaLimits: { resetsAt, rateLimitType: 'five_hour' }, message: { model: '<synthetic>' } },
    ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n',
);
const entry = ours.hooks[0];
const input = JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 'test', transcript_path: transcript });
const r = spawnSync(entry.command, entry.args, { input, encoding: 'utf8', timeout: 60_000, env: process.env });
check(r.status === 2, `the hook exits with 2 (got ${r.status})`);
check(/usage limit has reset/.test(r.stderr), 'its stderr carries the continue message');
console.log('log:\n' + fs.readFileSync(hook.hookLogPath(), 'utf8'));

// Off: the setting says false, so the hook stays quiet.
s = read();
s.autoContinueAtUsageLimit = false;
fs.writeFileSync(settingsFile, JSON.stringify(s));
const r2 = spawnSync(entry.command, entry.args, { input, encoding: 'utf8', timeout: 60_000, env: process.env });
check(r2.status === 0, `with the setting off it exits with 0 (got ${r2.status})`);

hook.removeHook();
s = read();
check(s.hooks.StopFailure.length === 1 && s.hooks.StopFailure[0].matcher === 'server_error', 'remove takes out only ours');
check(s.hooks.PreToolUse.length === 1 && s.autoContinueAtUsageLimit === false, 'remove keeps the rest');

hook.installHook(source);
check(hook.hookStatus().installed, 'install adds it again');
const r3 = spawnSync(process.execPath, [path.join(__dirname, '..', 'out', 'uninstall.js')], { env: process.env, encoding: 'utf8' });
s = read();
check(r3.status === 0 && !JSON.stringify(s).includes('headroom') && !fs.existsSync(hook.hookDir()), 'uninstall removes the entry and the folder');

// A settings file with no other hooks ends up with no "hooks" key at all.
fs.writeFileSync(settingsFile, '{"model":"opus"}');
hook.installHook(source);
hook.removeHook();
check(JSON.stringify(read()) === '{"model":"opus"}', 'install then remove leaves a plain file as it was');

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
