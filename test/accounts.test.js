// Several Claude accounts: the folder the extension follows, the panel setting's edits, and the Accounts tab's list,
// on made-up accounts in a temporary folder (CLAUDE_CONFIG_DIR is the "Main" account there).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
const main = path.join(dir, 'main');
const work = path.join(dir, 'work');
process.env.CLAUDE_CONFIG_DIR = main;
const { claudeHome, claudeConfigFile, setActiveConfigDir, configFileOf } = require('../out/claudeDir');
const { configDirOf, activeConfigDir, withConfigDir, accountEntries, listAccounts, newAccountFolder, accountId } = require('../out/accounts');
const { readUsage } = require('../out/claudeUsage');

test.after(() => {
    setActiveConfigDir(null);
    fs.rmSync(dir, { recursive: true, force: true });
});

const now = Date.now();
function account(folder, email, tier, fiveHour) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
        path.join(folder, '.claude.json'),
        JSON.stringify({
            oauthAccount: { emailAddress: email, organizationType: 'claude_pro', organizationRateLimitTier: tier },
            cachedUsageUtilization: { fetchedAtMs: now - 60_000, utilization: { five_hour: { utilization: fiveHour, resets_at: new Date(now + 3600_000).toISOString() } } },
        }),
    );
}
account(main, 'me@example.com', 'default_claude_ai', 40);
account(work, 'me@work.example', 'default_claude_max_5x', 96);

test('the folder followed: the default, or the active account set by the extension', () => {
    assert.equal(claudeHome(), main);
    assert.equal(claudeConfigFile(), path.join(main, '.claude.json'));
    setActiveConfigDir(work);
    assert.equal(claudeHome(), work);
    assert.equal(claudeConfigFile(), path.join(work, '.claude.json'));
    assert.equal(readUsage().fiveHour.percent, 96, 'the usage figures follow it');
    setActiveConfigDir(null);
    assert.equal(claudeHome(), main);
    assert.equal(configFileOf(work), path.join(work, '.claude.json'));
});

test("the panel setting's folder: the last CLAUDE_CONFIG_DIR wins, other variables are kept", () => {
    const env = [{ name: 'FOO', value: '1' }, { name: 'CLAUDE_CONFIG_DIR', value: 'C:/a' }, { name: 'CLAUDE_CONFIG_DIR', value: work }];
    assert.equal(configDirOf(env), work);
    assert.equal(configDirOf(undefined), null);
    assert.equal(configDirOf([{ name: 'CLAUDE_CONFIG_DIR', value: '  ' }]), null);
    assert.deepEqual(withConfigDir(env, 'D:/b'), [{ name: 'FOO', value: '1' }, { name: 'CLAUDE_CONFIG_DIR', value: 'D:/b' }]);
    assert.deepEqual(withConfigDir(env, null), [{ name: 'FOO', value: '1' }], 'back to the default: the entry goes');
    assert.deepEqual(withConfigDir('nonsense', work), [{ name: 'CLAUDE_CONFIG_DIR', value: work }]);
    assert.equal(activeConfigDir([{ name: 'CLAUDE_CONFIG_DIR', value: main }]), null, 'naming the default folder is the default');
    assert.equal(activeConfigDir([{ name: 'CLAUDE_CONFIG_DIR', value: work }]), work);
});

test('added accounts: well-formed, one per folder, never the default folder', () => {
    const entries = accountEntries([
        { name: 'Work', configDir: work },
        { name: 'Work again', configDir: work + path.sep },
        { name: 'Main by another name', configDir: main },
        { name: 'No folder' },
        'nonsense',
    ]);
    assert.deepEqual(entries, [{ name: 'Work', configDir: work }]);
});

test("the Accounts tab's list: each account's sign-in, plan and figures, and which is active", () => {
    const setting = [{ name: 'Work', configDir: work }];
    const list = listAccounts(setting, null);
    assert.deepEqual(list.map((a) => [a.name, a.active, a.added, a.email, a.plan, a.usage.fiveHour.percent]), [
        ['Main', true, false, 'me@example.com', 'Pro', 40],
        ['Work', false, true, 'me@work.example', 'Max 5x', 96],
    ]);
    assert.deepEqual(listAccounts(setting, work).map((a) => a.active), [false, true]);
    // A folder set in the panel's setting by hand, unknown to Headroom: listed, as active.
    const other = path.join(dir, 'other');
    const withOther = listAccounts(setting, other);
    assert.deepEqual(withOther.map((a) => [a.name, a.active, a.added, a.signedIn]), [
        ['Main', false, false, true],
        ['Work', false, true, true],
        ['other', true, false, false],
    ]);
    assert.notEqual(accountId(work), accountId(other));
    assert.equal(accountId(null), 'main');
});

test("each account's Continue automatically: Claude Code's setting and Headroom's hook in that account's folder", () => {
    const settings = (folder, data) => fs.writeFileSync(path.join(folder, 'settings.json'), JSON.stringify(data));
    const hook = { hooks: { StopFailure: [{ matcher: 'rate_limit', hooks: [{ type: 'command', command: 'node', args: [path.join(work, 'headroom/auto-continue.js')] }] }] } };
    settings(main, { autoContinueAtUsageLimit: true, ...hook });
    settings(work, { autoContinueAtUsageLimit: true });
    const list = () => listAccounts([{ name: 'Work', configDir: work }], work).map((a) => a.autoContinue);
    assert.deepEqual(list(), [true, false], "Work's setting is on, but without the hook the panel won't continue");
    settings(work, { autoContinueAtUsageLimit: false, ...hook });
    assert.deepEqual(list(), [true, false], 'the hook alone: the setting is off');
    settings(work, { autoContinueAtUsageLimit: true, ...hook });
    assert.deepEqual(list(), [true, true]);
    fs.rmSync(path.join(main, 'settings.json'));
    fs.rmSync(path.join(work, 'settings.json'));
});

test("a new account's folder is ~/.claude-<name>, never one that exists", () => {
    assert.equal(newAccountFolder('My Work!', dir), path.join(dir, '.claude-my-work'));
    fs.mkdirSync(path.join(dir, '.claude-my-work'));
    assert.equal(newAccountFolder('My Work!', dir), path.join(dir, '.claude-my-work-2'));
});
