import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { claudeHome } from './scanner';
import { defaultClaudeHome, inConfigDir } from './claudeDir';
import { readAutoContinue, readSettings, Settings, updateSettings } from './claudeSettings';

// Headroom's auto-continue hook: installing it in Claude Code's settings.json, keeping it working, and removing it.
// It doesn't import vscode, so the uninstall script (uninstall.ts) can use it too.
//
// The hook runs hook/auto-continue.js, copied to <Claude folder>/headroom. Claude Code's own program can't run a
// script, and Node.js may not be installed, but every VS Code build is Electron, which runs as plain Node.js when
// ELECTRON_RUN_AS_NODE=1 (VS Code's own `code` command relies on that). A hook can't set environment variables, so:
//   Windows: powershell.exe sets it and runs the script. Its output is piped so it waits for Code.exe, a windowed
//            program, and passes its exit code on.
//   macOS, Linux: /usr/bin/env sets it.

// The script runs for two events: when a usage limit stops a session, and when a session is opened again (after VS
// Code restarts, the Claude Code process that hit the limit is gone, and the reopened session's new one takes the
// wait over). Claude Code passes the event to the script, which handles both.
export const HOOK_EVENT = 'StopFailure';
export const HOOK_MATCHER = 'rate_limit';
export const RESUME_EVENT = 'SessionStart';
export const RESUME_MATCHER = 'resume';
const EVENTS: [string, string][] = [
    [HOOK_EVENT, HOOK_MATCHER],
    [RESUME_EVENT, RESUME_MATCHER],
];
// In seconds. The script never waits longer than 8 hours (28,800 s).
const HOOK_TIMEOUT = 30_000;
// Marks an entry as ours: the installed script's path, or the hand-installed copy's (headroom-auto-continue.js).
// Tested on the entry as JSON, where a Windows path's backslashes are doubled.
const OURS = /headroom[\\/-]+auto-continue\.js/i;

type HookEntry = { type: string; command: string; args?: string[]; [key: string]: unknown };

export function hookDir(): string {
    return path.join(claudeHome(), 'headroom');
}

export function hookScriptPath(): string {
    return path.join(hookDir(), 'auto-continue.js');
}

export function hookLogPath(): string {
    return path.join(hookDir(), 'auto-continue.log');
}

export const NO_RUNTIME =
    "This editor doesn't let extensions run scripts with its own program (ELECTRON_RUN_AS_NODE), and Node.js isn't " +
    'installed. Install Node.js from nodejs.org, then turn the switch on again.';

function runsScripts(exe: string, env: NodeJS.ProcessEnv): boolean {
    try {
        return spawnSync(exe, ['-e', 'process.exit(42)'], { env, timeout: 15_000, windowsHide: true }).status === 42;
    } catch {
        return false;
    }
}

// The program that will run the script: this editor's own, or else Node.js. null when neither works.
export function findRuntime(): string | null {
    if (runsScripts(process.execPath, { ...process.env, ELECTRON_RUN_AS_NODE: '1' })) return process.execPath;
    try {
        const r = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
        const exe = r.status === 0 ? r.stdout.trim() : '';
        if (exe && fs.existsSync(exe)) return exe;
    } catch {
        // No Node.js.
    }
    return null;
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function hookEntry(runtime: string, script: string): HookEntry {
    const common = { asyncRewake: true, timeout: HOOK_TIMEOUT };
    if (process.platform === 'win32') {
        const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const run = `$env:ELECTRON_RUN_AS_NODE='1'; & ${psQuote(runtime)} ${psQuote(script)} | Out-Host; exit $LASTEXITCODE`;
        return { type: 'command', command: ps, args: ['-NoProfile', '-NonInteractive', '-Command', run], ...common };
    }
    return { type: 'command', command: '/usr/bin/env', args: ['ELECTRON_RUN_AS_NODE=1', runtime, script], ...common };
}

// The runtime an entry of ours runs, or null for an entry in another form (such as the hand-installed one).
function runtimeOf(entry: HookEntry): string | null {
    const args = entry.args ?? [];
    if (process.platform === 'win32') {
        const m = /& '((?:[^']|'')*)'/.exec(args[args.length - 1] ?? '');
        return m ? m[1].replace(/''/g, "'") : null;
    }
    return args[0] === 'ELECTRON_RUN_AS_NODE=1' && args[1] ? args[1] : null;
}

function isOurs(h: unknown): h is HookEntry {
    return !!h && typeof h === 'object' && OURS.test(JSON.stringify(h));
}

function groupsOf(data: Settings, event: string): unknown[] {
    const groups = data.hooks?.[event];
    return Array.isArray(groups) ? groups : [];
}

function ourEntry(data: Settings, event = HOOK_EVENT): HookEntry | null {
    for (const g of groupsOf(data, event) as any[]) {
        const h = Array.isArray(g?.hooks) ? g.hooks.find(isOurs) : undefined;
        if (h) return h;
    }
    return null;
}

// Takes our entries out of both events, and any group or object left empty. Returns whether anything changed.
function removeOurs(data: Settings): boolean {
    let changed = false;
    for (const [event] of EVENTS) changed = removeOursFrom(data, event) || changed;
    if (changed && data.hooks && Object.keys(data.hooks).length === 0) delete data.hooks;
    return changed;
}

function removeOursFrom(data: Settings, event: string): boolean {
    let changed = false;
    const kept: unknown[] = [];
    for (const g of groupsOf(data, event) as any[]) {
        if (!Array.isArray(g?.hooks)) {
            kept.push(g);
            continue;
        }
        const hooks = g.hooks.filter((h: unknown) => !isOurs(h));
        if (hooks.length === g.hooks.length) kept.push(g);
        else {
            changed = true;
            if (hooks.length > 0) kept.push({ ...g, hooks });
        }
    }
    if (!changed) return false;
    if (kept.length > 0) data.hooks[event] = kept;
    else delete data.hooks[event];
    return true;
}

function addOurs(data: Settings, entry: HookEntry): void {
    if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) data.hooks = {};
    for (const [event, matcher] of EVENTS) {
        if (!Array.isArray(data.hooks[event])) data.hooks[event] = [];
        data.hooks[event].push({ matcher, hooks: [entry] });
    }
}

// Copies the extension's script over the installed one when they differ.
function copyScript(source: string): void {
    const text = fs.readFileSync(source, 'utf8');
    const dest = hookScriptPath();
    let old: string | null = null;
    try {
        old = fs.readFileSync(dest, 'utf8');
    } catch {
        // Not copied yet.
    }
    if (old === text) return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text, 'utf8');
}

export interface HookStatus {
    installed: boolean;
    // Set when the hook is in the settings but can't work: its program or script is missing.
    problem?: string;
}

// Whether sessions in an account's folder continue by themselves in the VS Code panel: Claude Code's setting is on
// and Headroom's hook is in that folder's settings. For the Accounts tab.
export function autoContinueIn(dir: string): boolean {
    try {
        return readAutoContinue(dir) === true && ourEntry(readSettings(dir)) !== null;
    } catch {
        return false;
    }
}

export function hookStatus(): HookStatus {
    let entry: HookEntry | null;
    try {
        entry = ourEntry(readSettings());
    } catch {
        return { installed: false };
    }
    if (!entry) return { installed: false };
    const runtime = runtimeOf(entry);
    if (!runtime || !fs.existsSync(runtime)) return { installed: true, problem: "The program that runs the hook isn't there any more." };
    if (!fs.existsSync(hookScriptPath())) return { installed: true, problem: `The hook's script (${hookScriptPath()}) is missing.` };
    return { installed: true };
}

// Copies the script and puts our entry in the settings, replacing any earlier one. Throws NO_RUNTIME when nothing
// can run the script.
export function installHook(source: string): void {
    const runtime = findRuntime();
    if (!runtime) throw new Error(NO_RUNTIME);
    copyScript(source);
    const entry = hookEntry(runtime, hookScriptPath());
    updateSettings((data) => {
        removeOurs(data);
        addOurs(data, entry);
        return true;
    });
    recordHookFolder();
}

// Every other account's Claude Code folder Headroom installed the hook in (the default one always counts), for the
// uninstall script: it runs after VS Code has closed, so it can't read the accounts setting.
export function hookFoldersFile(): string {
    return path.join(defaultClaudeHome(), 'headroom', 'hook-folders.json');
}

export function hookFolders(): string[] {
    try {
        const list = JSON.parse(fs.readFileSync(hookFoldersFile(), 'utf8'));
        return Array.isArray(list) ? list.filter((d) => typeof d === 'string') : [];
    } catch {
        return [];
    }
}

function recordHookFolder(): void {
    const home = path.resolve(claudeHome());
    const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (same(home, path.resolve(defaultClaudeHome()))) return;
    const list = hookFolders();
    if (list.some((d) => same(path.resolve(d), home))) return;
    try {
        fs.mkdirSync(path.dirname(hookFoldersFile()), { recursive: true });
        fs.writeFileSync(hookFoldersFile(), JSON.stringify([...list, home], null, 2));
    } catch {
        // The uninstall then leaves that account's hook: removing it by hand is in the README.
    }
}

// The Claude Code folders our hook is in now: the default one and every other one it was installed in.
export function hookedFolders(): string[] {
    return [defaultClaudeHome(), ...hookFolders()].filter((dir) => inConfigDir(dir, hookPresent));
}

// Puts the hook back in each of these folders where it's missing; returns the folders it went back in. For the move
// from the old extension ID (oldCopy.ts): the old copy's uninstall script takes the hook out of every folder.
export function restoreHooks(folders: string[], source: string): string[] {
    const restored: string[] = [];
    for (const dir of folders) {
        inConfigDir(dir, () => {
            if (hookPresent() || !fs.existsSync(dir)) return;
            try {
                installHook(source);
                restored.push(dir);
            } catch {
                // The settings file isn't plain JSON or nothing can run the script: the Limits tab shows the state.
            }
        });
    }
    return restored;
}

function hookPresent(): boolean {
    try {
        return ourEntry(readSettings()) !== null;
    } catch {
        return false;
    }
}

// Takes our entries out of the settings. The copied script stays, so a hook already waiting can finish.
export function removeHook(): void {
    updateSettings(removeOurs);
}

// Keeps an installed hook working after the extension or the editor changes: copies a newer script, and when the
// hook's program is gone (the editor moved), an entry is in an older form or the reopened-session entry is missing
// (installed before 0.4), writes both again. Does nothing when the hook isn't installed. A hook that still works
// keeps its program, so two editors don't keep swapping it.
export function refreshHook(source: string): void {
    const data = readSettings();
    const entry = ourEntry(data);
    if (!entry) return;
    copyScript(source);
    const old = runtimeOf(entry);
    const runtime = old && fs.existsSync(old) ? old : findRuntime();
    if (!runtime) return;
    const want = JSON.stringify(hookEntry(runtime, hookScriptPath()));
    if (EVENTS.every(([event]) => JSON.stringify(ourEntry(data, event)) === want)) return;
    updateSettings((d) => {
        removeOurs(d);
        addOurs(d, JSON.parse(want));
        return true;
    });
}
