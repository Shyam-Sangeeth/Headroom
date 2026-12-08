// Several Claude accounts, for the Accounts tab. Claude Code keeps each account's sign-in, sessions and settings in a
// folder of its own (CLAUDE_CONFIG_DIR, or ~/.claude by default), and signs in there itself: Headroom never reads or
// copies a login. The Claude Code panel uses the folder that its claudeCode.environmentVariables setting names, and
// reads that setting each time it starts a session, so switching is changing that one variable. Doesn't import vscode,
// so the tests can run it.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { autoContinueIn } from './autoContinueHook';
import { configFileOf, defaultClaudeHome } from './claudeDir';
import { Billing, LimitWindow, readAccount, readUsage } from './claudeUsage';
import { samePath } from './limitList';

export const CONFIG_DIR_VAR = 'CLAUDE_CONFIG_DIR';

// One entry of claudeCode.environmentVariables.
export interface EnvVar {
    name: string;
    value: string;
}

// An account added in Headroom (the headroom.accounts setting).
export interface AccountEntry {
    name: string;
    configDir: string;
}

export interface AccountView {
    id: string;                 // 'main' for the default folder, else from the folder's path
    name: string;
    configDir: string | null;   // null: the default folder (no CLAUDE_CONFIG_DIR in the panel's setting)
    folder: string;             // the folder itself, for showing
    active: boolean;            // the one the Claude Code panel uses now
    added: boolean;             // in headroom.accounts (Main and a folder set by hand aren't, so can't be removed)
    email: string | null;
    plan: string | null;
    billing: Billing;
    signedIn: boolean;
    autoContinue: boolean;      // Continue automatically at usage limit is on in that folder (setting and hook)
    accountUuid: string | null; // the signed-in account's id, which session files name their owner by
    // Main's chats: 'main' for Main itself, 'shared' when its chat folders link to Main's, 'empty' when they could
    // (no chats of its own yet), 'own' when it has chats of its own (sharing would have to move them: not offered).
    history: 'main' | 'shared' | 'empty' | 'own';
    usage: { fetchedAt: number; fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null;
}

// The folder the panel's setting names, or null when it names none. Claude Code applies the entries in order, so the
// last one wins.
export function configDirOf(env: unknown): string | null {
    if (!Array.isArray(env)) return null;
    for (let i = env.length - 1; i >= 0; i--) {
        const e = env[i];
        if (e && e.name === CONFIG_DIR_VAR && typeof e.value === 'string' && e.value.trim()) return e.value.trim();
    }
    return null;
}

// The account the panel uses: its folder, or null for the default (also when the setting names the default folder).
export function activeConfigDir(env: unknown): string | null {
    const dir = configDirOf(env);
    return dir && !samePath(dir, defaultClaudeHome()) ? dir : null;
}

// The setting with `dir` as the panel's folder (null: the default, so the entry goes). Every other variable stays.
export function withConfigDir(env: unknown, dir: string | null): EnvVar[] {
    const kept = (Array.isArray(env) ? env : []).filter((e) => !(e && e.name === CONFIG_DIR_VAR)) as EnvVar[];
    return dir === null ? kept : [...kept, { name: CONFIG_DIR_VAR, value: dir }];
}

export function accountId(dir: string | null): string {
    if (dir === null) return 'main';
    const key = path.resolve(dir).replace(/[\\/]+$/, '');
    return crypto.createHash('sha1').update(process.platform === 'win32' ? key.toLowerCase() : key).digest('hex').slice(0, 12);
}

// The added accounts from the setting: well-formed entries only, one per folder, without the default folder.
export function accountEntries(setting: unknown): AccountEntry[] {
    const out: AccountEntry[] = [];
    for (const e of Array.isArray(setting) ? setting : []) {
        if (!e || typeof e.name !== 'string' || typeof e.configDir !== 'string' || !e.configDir.trim()) continue;
        const configDir = e.configDir.trim();
        if (samePath(configDir, defaultClaudeHome()) || out.some((x) => samePath(x.configDir, configDir))) continue;
        out.push({ name: e.name.trim() || path.basename(configDir), configDir });
    }
    return out;
}

function view(name: string, configDir: string | null, active: boolean, added: boolean): AccountView {
    const file = configFileOf(configDir);
    const a = readAccount(file);
    const u = readUsage(file);
    return {
        id: accountId(configDir),
        name,
        configDir,
        folder: configDir ?? defaultClaudeHome(),
        active,
        added,
        email: a.email,
        plan: a.plan,
        billing: a.billing,
        signedIn: a.signedIn,
        autoContinue: autoContinueIn(configDir ?? defaultClaudeHome()),
        accountUuid: a.accountUuid,
        history: configDir === null ? 'main' : historyState(configDir),
        usage: u ? { fetchedAt: u.fetchedAt, fiveHour: u.fiveHour, weekly: u.weekly } : null,
    };
}

// Every account: Main (the default folder) first, then the added ones, then the panel's folder if it's set by hand to
// one Headroom doesn't know. `activeDir` is activeConfigDir of the panel's setting.
export function listAccounts(setting: unknown, activeDir: string | null, mainName = 'Main'): AccountView[] {
    const entries = accountEntries(setting);
    const out = [view(mainName, null, activeDir === null, false)];
    for (const e of entries) out.push(view(e.name, e.configDir, activeDir !== null && samePath(activeDir, e.configDir), true));
    if (activeDir !== null && !entries.some((e) => samePath(e.configDir, activeDir))) {
        out.push(view(path.basename(activeDir), activeDir, true, false));
    }
    return out;
}

// ---- Sharing Main's chats ----
// Claude Code keeps an account's chats in <folder>projects and their checkpoints (for /rewind) in
// <folder>ile-history. Linking both to Main's (a directory junction, no administrator rights needed) lets every
// account list, reopen and continue the same chats. Each reply still counts towards the account that made it: session
// files name their owner (SessionFile.owners). Headroom only ever replaces a folder that holds no files.

export const SHARED_FOLDERS = ['projects', 'file-history'];

// The real folder behind a path (a junction resolved), or null when there's none.
function real(p: string): string | null {
    try {
        return fs.realpathSync.native(p);
    } catch {
        return null;
    }
}

export function isLinked(p: string): boolean {
    try {
        return fs.lstatSync(p).isSymbolicLink();
    } catch {
        return false;
    }
}

// Whether a folder holds any file at any depth (empty folders don't count). Links aren't followed.
function hasFiles(dir: string): boolean {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return false;
    }
    return entries.some((e) => (e.isDirectory() ? hasFiles(path.join(dir, e.name)) : true));
}

export function historyState(configDir: string, mainHome = defaultClaudeHome()): 'shared' | 'empty' | 'own' {
    const linked = SHARED_FOLDERS.every((f) => {
        const p = path.join(configDir, f);
        return isLinked(p) && real(p) !== null && real(p) === real(path.join(mainHome, f));
    });
    if (linked) return 'shared';
    return SHARED_FOLDERS.some((f) => !isLinked(path.join(configDir, f)) && hasFiles(path.join(configDir, f))) ? 'own' : 'empty';
}

// Links an account's chat folders to Main's. Throws when one holds a file, or Main's folder is inside the account's.
// Each folder is swapped without a moment when it's missing: the link is made under a temporary name, the old empty
// folder moved aside, and the link renamed into its place; a step that fails puts things back. (Deleting the folder
// first lost it on 2026-12-09: a file watcher on it left it "delete pending", so the link couldn't take its name.)
export function shareHistory(configDir: string, mainHome = defaultClaudeHome()): void {
    const account = path.resolve(configDir).toLowerCase() + path.sep;
    if ((path.resolve(mainHome).toLowerCase() + path.sep).startsWith(account)) throw new Error(`Main's folder (${mainHome}) is inside ${configDir}.`);
    for (const f of SHARED_FOLDERS) {
        const p = path.join(configDir, f);
        if (!isLinked(p) && hasFiles(p)) throw new Error(`${p} holds chats of its own, so Headroom won't replace it.`);
    }
    for (const f of SHARED_FOLDERS) {
        const p = path.join(configDir, f);
        const target = path.join(mainHome, f);
        fs.mkdirSync(target, { recursive: true });
        if (isLinked(p) && real(p) === real(target)) continue;
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const temp = `${p}.headroom-link`;
        if (isLinked(temp)) fs.unlinkSync(temp);
        fs.symlinkSync(target, temp, 'junction');
        let aside: string | null = null;
        try {
            if (isLinked(p)) {
                fs.unlinkSync(p);
            } else if (fs.existsSync(p)) {
                aside = `${p}.headroom-old-${Date.now()}`;
                fs.renameSync(p, aside);
            }
            fs.renameSync(temp, p);
        } catch (e) {
            try {
                if (aside && !fs.existsSync(p)) fs.renameSync(aside, p);
            } catch {
                // Left as it was moved aside; the next try sees it.
            }
            if (isLinked(temp)) fs.unlinkSync(temp);
            throw e;
        }
        if (aside) {
            try {
                fs.rmSync(aside, { recursive: true }); // empty folders only, checked above
            } catch {
                // Still watched by something: an empty folder, harmless.
            }
        }
    }
}

// Back to chat folders of its own, empty. Main's chats stay where they are: only the links go.
export function unshareHistory(configDir: string): void {
    for (const f of SHARED_FOLDERS) {
        const p = path.join(configDir, f);
        if (isLinked(p)) fs.unlinkSync(p);
        fs.mkdirSync(p, { recursive: true });
    }
}

// A new account's folder: ~/.claude-<name>, made unique.
export function newAccountFolder(name: string, home = os.homedir()): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
    let dir = path.join(home, `.claude-${slug}`);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(home, `.claude-${slug}-${n}`);
    return dir;
}
