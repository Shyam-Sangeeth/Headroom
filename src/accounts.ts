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

// A new account's folder: ~/.claude-<name>, made unique.
export function newAccountFolder(name: string, home = os.homedir()): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
    let dir = path.join(home, `.claude-${slug}`);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(home, `.claude-${slug}-${n}`);
    return dir;
}
