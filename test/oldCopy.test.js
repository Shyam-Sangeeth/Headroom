const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-oldcopy-'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
const { copyOldStorage, forgetHookRestore, hookRestoreDue, noteHookedFolders, oldCopyOnDisk, otherCopyInstalled } = require('../out/oldCopy');

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function write(file, text = 'x') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

test("the old extension ID's storage is copied into the new one, once, without lock files", () => {
    const root = path.join(tmp, 'globalStorage');
    const oldDir = path.join(root, 'shyam-sangeeth.headroom');
    const newDir = path.join(root, 'shyam-sangeeth.headroom-for-claude-code');
    write(path.join(oldDir, 'scan-cache.json'), '{"v":1}');
    write(path.join(oldDir, 'reminded', 'alert%3A5-hour'));
    write(path.join(oldDir, 'accounts', 'abc', 'usage-report.json'));
    write(path.join(oldDir, 'usage-refresh.lock'));

    assert.equal(copyOldStorage(newDir), true);
    assert.equal(fs.readFileSync(path.join(newDir, 'scan-cache.json'), 'utf8'), '{"v":1}');
    assert.ok(fs.existsSync(path.join(newDir, 'reminded', 'alert%3A5-hour')));
    assert.ok(fs.existsSync(path.join(newDir, 'accounts', 'abc', 'usage-report.json')));
    assert.ok(!fs.existsSync(path.join(newDir, 'usage-refresh.lock')));
    assert.ok(fs.existsSync(path.join(oldDir, 'scan-cache.json')), 'the old folder is left as it was');

    // Once the new folder has files, the old one is never copied over it again.
    write(path.join(oldDir, 'scan-cache.json'), '{"v":2}');
    assert.equal(copyOldStorage(newDir), false);
    assert.equal(fs.readFileSync(path.join(newDir, 'scan-cache.json'), 'utf8'), '{"v":1}');
});

test('nothing is copied when there is no old storage, or the extension still runs under the old ID', () => {
    const root = path.join(tmp, 'globalStorage2');
    assert.equal(copyOldStorage(path.join(root, 'shyam-sangeeth.headroom-for-claude-code')), false);
    write(path.join(root, 'shyam-sangeeth.headroom', 'scan-cache.json'));
    assert.equal(copyOldStorage(path.join(root, 'shyam-sangeeth.headroom')), false);
});

test("uninstalling one copy keeps the hook while Headroom stays installed under its other ID", () => {
    const ext = path.join(tmp, 'extensions');
    const oldCopy = path.join(ext, 'shyam-sangeeth.headroom-0.4.2');
    const newCopy = path.join(ext, 'shyam-sangeeth.headroom-for-claude-code-0.4.2');
    fs.mkdirSync(oldCopy, { recursive: true });
    fs.mkdirSync(path.join(ext, 'anthropic.claude-code-2.1.337-win32-x64'), { recursive: true });

    // Only the old copy: uninstalling it cleans up.
    assert.equal(otherCopyInstalled(oldCopy), false);

    // The new copy is there too: uninstalling the old one must leave the hook, and the other way round.
    fs.mkdirSync(newCopy, { recursive: true });
    assert.equal(otherCopyInstalled(oldCopy), true);
    assert.equal(otherCopyInstalled(newCopy), true);

    // A copy VS Code has marked for removal doesn't count.
    write(path.join(ext, '.obsolete'), JSON.stringify({ 'shyam-sangeeth.headroom-0.4.2': true }));
    assert.equal(otherCopyInstalled(newCopy), false);

    // Another version under the same ID isn't another copy.
    fs.mkdirSync(path.join(ext, 'shyam-sangeeth.headroom-for-claude-code-0.4.1'), { recursive: true });
    assert.equal(otherCopyInstalled(newCopy), false);
});

test("while the old copy is on disk the hook's folders are noted, and once it has gone they're due a restore", () => {
    const ext = path.join(tmp, 'extensions-restore');
    const storage = path.join(tmp, 'storage-restore');
    const oldFolder = path.join(ext, 'shyam-sangeeth.headroom-0.4.1');
    fs.mkdirSync(oldFolder, { recursive: true });
    fs.mkdirSync(path.join(ext, 'shyam-sangeeth.headroom-for-claude-code-0.4.4'), { recursive: true });
    assert.equal(oldCopyOnDisk(ext), true);

    noteHookedFolders(storage, ['C:/a', 'C:/b']);
    noteHookedFolders(storage, ['C:/c']); // noted once: a later start doesn't replace the list
    assert.equal(hookRestoreDue(storage, ext), null, 'not while the old copy is still on disk');

    fs.rmSync(oldFolder, { recursive: true });
    assert.equal(oldCopyOnDisk(ext), false, 'the new copy alone is not the old one');
    assert.deepEqual(hookRestoreDue(storage, ext), ['C:/a', 'C:/b']);

    forgetHookRestore(storage);
    assert.equal(hookRestoreDue(storage, ext), null);
    noteHookedFolders(storage, []);
    assert.equal(hookRestoreDue(storage, ext), null, 'no hook anywhere: nothing noted');
});
