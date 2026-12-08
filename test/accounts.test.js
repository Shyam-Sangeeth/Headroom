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
const { configDirOf, activeConfigDir, withConfigDir, accountEntries, listAccounts, newAccountFolder, accountId, historyState, shareHistory, unshareHistory, isLinked, linksToMain, labelFiles, fallbackOwner } = require('../out/accounts');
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

test("sharing Main's chats: links an empty account's chat folders, refuses one with chats, and unlinking keeps Main's", () => {
    const nl = String.fromCharCode(10);
    const chat = path.join(main, 'projects', 'C--proj', 'abc.jsonl');
    fs.mkdirSync(path.dirname(chat), { recursive: true });
    fs.writeFileSync(chat, '{}' + nl);
    const fresh = path.join(dir, 'fresh');
    fs.mkdirSync(path.join(fresh, 'projects', 'C--Users-me', 'memory'), { recursive: true }); // what Claude Code makes
    assert.equal(historyState(fresh, main), 'empty');
    shareHistory(fresh, main);
    assert.equal(historyState(fresh, main), 'shared');
    assert.ok(isLinked(path.join(fresh, 'projects')) && isLinked(path.join(fresh, 'file-history')));
    assert.ok(fs.existsSync(path.join(fresh, 'projects', 'C--proj', 'abc.jsonl')), "Main's chat is seen through the link");
    shareHistory(fresh, main); // again: nothing changes
    unshareHistory(fresh);
    assert.equal(historyState(fresh, main), 'empty');
    assert.ok(fs.existsSync(chat), "unlinking leaves Main's chats where they are");
    // An account with a chat of its own isn't touched.
    const busy = path.join(dir, 'busy');
    fs.mkdirSync(path.join(busy, 'projects', 'C--x'), { recursive: true });
    fs.writeFileSync(path.join(busy, 'projects', 'C--x', 'own.jsonl'), '{}' + nl);
    assert.equal(historyState(busy, main), 'own');
    assert.throws(() => shareHistory(busy, main), /holds chats of its own/);
    assert.ok(fs.existsSync(path.join(busy, 'projects', 'C--x', 'own.jsonl')));
    assert.equal(isLinked(path.join(busy, 'file-history')), false, 'nothing linked when it refuses');
});

test('sharing works while the folder is being watched, and never leaves it missing', () => {
    // On 2026-12-09 a watcher on the folder left the old way (delete, then link) with neither folder nor link.
    const watched = path.join(dir, 'watched');
    fs.mkdirSync(path.join(watched, 'projects', 'C--Users-me', 'memory'), { recursive: true });
    const watcher = fs.watch(path.join(watched, 'projects'), { recursive: true }, () => {});
    try {
        shareHistory(watched, main);
    } finally {
        watcher.close();
    }
    assert.equal(historyState(watched, main), 'shared');
    // A folder missing altogether (what the old way left) is linked too.
    const missing = path.join(dir, 'missing');
    fs.mkdirSync(missing);
    shareHistory(missing, main);
    assert.equal(historyState(missing, main), 'shared');
    assert.throws(() => shareHistory(main, path.join(main, 'inner')), /inside/, "Main's folder can't be inside the account's");
});

test("a link of the user's own is never replaced, and removing an account unlinks a share that stopped halfway", () => {
    // projects links to a folder of the user's (with chats in it): the account's own, left alone.
    const synced = path.join(dir, 'synced-projects');
    fs.mkdirSync(path.join(synced, 'C--y'), { recursive: true });
    fs.writeFileSync(path.join(synced, 'C--y', 'mine.jsonl'), '{}');
    const linked = path.join(dir, 'linked');
    fs.mkdirSync(linked);
    fs.symlinkSync(synced, path.join(linked, 'projects'), 'junction');
    assert.equal(historyState(linked, main), 'own');
    assert.throws(() => shareHistory(linked, main), /link to another folder/);
    assert.equal(fs.realpathSync.native(path.join(linked, 'projects')), fs.realpathSync.native(synced), 'its link stays');
    unshareHistory(linked, main);
    assert.ok(isLinked(path.join(linked, 'projects')), "unsharing leaves a link that isn't Headroom's");
    // Half shared: projects links to Main's, file-history doesn't. Not "shared", but it does reach Main's chats.
    const half = path.join(dir, 'half');
    fs.mkdirSync(path.join(half, 'file-history'), { recursive: true });
    fs.symlinkSync(path.join(main, 'projects'), path.join(half, 'projects'), 'junction');
    assert.equal(historyState(half, main), 'empty');
    assert.equal(linksToMain(half, main), true);
    unshareHistory(half, main);
    assert.equal(linksToMain(half, main), false);
    assert.equal(isLinked(path.join(half, 'projects')), false, 'a folder of its own again');
});

test("each file is labelled with the account that last wrote it, by name and id, unless it's the active one's", () => {
    const view = (id, name, configDir, uuid, active) => ({ id, name, configDir, folder: configDir ?? main, active, accountUuid: uuid });
    // Two accounts with the same name: the id tells them apart.
    const list = [view('main', 'Main', null, 'u-main', false), view('w1', 'Work', path.join(dir, 'w1'), 'u-w1', true), view('w2', 'Work', path.join(dir, 'w2'), 'u-w2', false)];
    const file = (sessionId, owners, kind = 'session') => ({ sessionId, kind, owners });
    const out = labelFiles([file('a', [[1, 'u-w1']]), file('b', [[1, 'u-w2']]), file('b', undefined, 'subagent'), file('c', undefined), file('d', [[1, 'u-gone']])], list, list[0]);
    assert.deepEqual(out.map((f) => [f.sessionId, f.kind, f.account ?? null, f.accountId ?? null]), [
        ['a', 'session', null, null],
        ['b', 'session', 'Work', 'w2'],
        ['b', 'subagent', 'Work', 'w2'],
        ['c', 'session', 'Main', 'main'],
        ['d', 'session', 'Main', 'main'],
    ]);
    assert.equal(fallbackOwner(list, list[0]), 'u-main', "Main's folder: Main wrote what names no owner");
    assert.equal(fallbackOwner(list, list[2]), 'u-w2', "an account's own folder: that account");
    assert.equal(fallbackOwner(list, undefined), null);
});

test("a new account's folder is ~/.claude-<name>, never one that exists", () => {
    assert.equal(newAccountFolder('My Work!', dir), path.join(dir, '.claude-my-work'));
    fs.mkdirSync(path.join(dir, '.claude-my-work'));
    assert.equal(newAccountFolder('My Work!', dir), path.join(dir, '.claude-my-work-2'));
});
