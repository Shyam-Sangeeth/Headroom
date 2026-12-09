// Starting the extension: activate() with a stand-in for VS Code's API, in a temporary home folder. The other tests
// can't load extension.ts (it imports vscode), so this is what catches a crash on start: on 2026-12-09 0.4.0 failed
// to activate because the account runtime asked the dashboard for its scanner before the dashboard had it.
// HEADROOM_EXTENSION_DIR starts another copy instead of this folder's: the workflow points it at the unpacked .vsix, so
// a file the package leaves out shows up too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
const chat = path.join(home, '.claude', 'projects', 'C--x', 'chat.jsonl');
fs.mkdirSync(path.dirname(chat), { recursive: true });
fs.writeFileSync(chat, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } }) + String.fromCharCode(10));

// Anything the extension asks for that the stand-in doesn't define: a callable object that answers anything.
const any = () =>
    new Proxy(function () {}, {
        get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : any()),
        apply: () => any(),
        construct: () => any(),
    });
const orAny = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : any()) });
const disposable = { dispose() {} };
const vscode = orAny({
    workspace: orAny({
        // Every setting at its default; refreshUsageMinutes 0 so no /usage runs.
        getConfiguration: () => ({ get: (k, d) => (k === 'refreshUsageMinutes' ? 0 : d), update: async () => {}, inspect: () => undefined }),
        workspaceFolders: [],
        onDidChangeConfiguration: () => disposable,
    }),
    window: orAny({
        createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
        registerWebviewViewProvider: () => disposable,
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
    }),
    // Only Claude Code is installed: no older copy of Headroom (oldCopy.ts), which would stop this one starting.
    extensions: {
        getExtension: (id) => (id === 'anthropic.claude-code' ? { extensionPath: home, packageJSON: { version: '0' } } : undefined),
        all: [],
    },
    commands: { registerCommand: () => disposable, executeCommand: async () => undefined },
    Uri: { file: (p) => ({ fsPath: p, path: p }), joinPath: (u, ...p) => ({ fsPath: path.join(u.fsPath, ...p) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1 },
});
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    return request === 'vscode' ? 'vscode' : resolve.call(this, request, ...rest);
};
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscode };

// An extension that fails halfway through starting leaves its file watchers running, and the test would never end:
// once it has reported, this file's process ends anyway, failed or not.
test.after(() => setTimeout(() => process.exit(), 200).unref());

test("with the old ID's copy still installed, it doesn't start and offers to uninstall that copy", async () => {
    const root = path.resolve(process.env.HEADROOM_EXTENSION_DIR || path.join(__dirname, '..'));
    const saved = { ...vscode.extensions };
    const savedWindow = { warn: vscode.window.showWarningMessage, error: vscode.window.showErrorMessage };
    const savedRun = vscode.commands.executeCommand;
    const shown = [];
    const ran = [];
    const rejections = [];
    const onRejection = (e) => rejections.push(e);
    process.on('unhandledRejection', onRejection);
    vscode.extensions.getExtension = (id) => (id === 'shyam-sangeeth.headroom' ? { id, packageJSON: { version: '0.4.1' } } : undefined);
    vscode.window.showWarningMessage = async (text) => {
        shown.push(['warning', text]);
        return 'Uninstall Older Copy';
    };
    vscode.window.showErrorMessage = async (text) => void shown.push(['error', text]);
    // The uninstall fails, as when another window has already done it or the copy can't be removed from here.
    vscode.commands.executeCommand = async (command) => {
        ran.push(command);
        if (command === 'workbench.extensions.uninstallExtension') throw new Error('not here');
    };
    const ctx = {
        extension: { id: 'shyam-sangeeth.headroom-for-claude-code' },
        subscriptions: [],
        globalState: { get: (k, d) => d, update: async () => {}, keys: () => [] },
        globalStorageUri: { fsPath: path.join(home, 'storage-old-copy') },
        extensionPath: root,
        asAbsolutePath: (p) => path.join(root, p),
    };
    try {
        require(path.join(root, 'out', 'extension.js')).activate(ctx);
        await new Promise((r) => setTimeout(r, 200));
    } finally {
        Object.assign(vscode.extensions, saved);
        vscode.window.showWarningMessage = savedWindow.warn;
        vscode.window.showErrorMessage = savedWindow.error;
        vscode.commands.executeCommand = savedRun;
        process.off('unhandledRejection', onRejection);
    }
    assert.equal(ctx.subscriptions.length, 0, 'nothing registered beside the old copy');
    assert.ok(!fs.existsSync(ctx.globalStorageUri.fsPath), 'nothing copied or written yet');
    assert.deepEqual(ran, ['workbench.extensions.uninstallExtension']);
    assert.equal(shown.length, 2);
    assert.match(shown[0][1], /older copy \(shyam-sangeeth\.headroom\) is still installed/);
    assert.equal(shown[1][0], 'error');
    assert.match(shown[1][1], /Uninstall "shyam-sangeeth\.headroom" from the Extensions view/);
    assert.deepEqual(rejections, []);
});

test('the extension starts, and runs its first seconds without an error', async () => {
    const errors = [];
    let started = 0;
    const onError = (e) => errors.push(e);
    process.on('uncaughtException', onError);
    process.on('unhandledRejection', onError);
    const root = path.resolve(process.env.HEADROOM_EXTENSION_DIR || path.join(__dirname, '..'));
    const memento = () => {
        const m = new Map();
        return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: async (k, v) => void m.set(k, v), keys: () => [...m.keys()] };
    };
    const ctx = {
        extension: { id: 'shyam-sangeeth.headroom-for-claude-code' },
        subscriptions: [],
        globalState: memento(),
        workspaceState: memento(),
        globalStorageUri: { fsPath: path.join(home, 'storage') },
        extensionPath: root,
        extensionUri: { fsPath: root },
        asAbsolutePath: (p) => path.join(root, p),
    };
    try {
        require(path.join(root, 'out', 'extension.js')).activate(ctx);
        // The scan, its first refresh and the hook refresh (3 s) all run in this time.
        await new Promise((r) => setTimeout(r, 4000));
        // It really started: it registered its view and commands, rather than stopping early.
        started = ctx.subscriptions.length;
    } catch (e) {
        errors.push(e);
    } finally {
        for (const d of ctx.subscriptions.splice(0)) {
            try {
                d.dispose();
            } catch {
                // Keep stopping the rest.
            }
        }
        process.off('uncaughtException', onError);
        process.off('unhandledRejection', onError);
        fs.rmSync(home, { recursive: true, force: true });
    }
    assert.deepEqual(errors.map((e) => String(e && e.stack ? e.stack : e)), []);
    assert.ok(started > 5, `it registered only ${started} things`);
});
