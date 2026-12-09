import * as os from 'os';
import * as path from 'path';

// Which Claude Code folder Headroom follows. Claude Code keeps an account's sign-in, sessions and settings in one
// folder: ~/.claude, or the one CLAUDE_CONFIG_DIR names. With several accounts (the Accounts tab), the active one is
// the folder the Claude Code panel uses (its claudeCode.environmentVariables setting), and the extension sets it here.
// Every module that reads Claude Code's files asks this one, so a switch takes effect everywhere at once. Doesn't
// import vscode, so the tests can run it.

let active: string | null = null;

// null goes back to the default folder.
export function setActiveConfigDir(dir: string | null): void {
    active = dir;
}

// Runs fn with another folder active (null: the default), then goes back to the one before. For work on another
// account's folder, such as its hook; fn must finish before returning (nothing async).
export function inConfigDir<T>(dir: string | null, fn: () => T): T {
    const was = active;
    active = dir;
    try {
        return fn();
    } finally {
        active = was;
    }
}

// The folder Claude Code uses when nothing picks another: CLAUDE_CONFIG_DIR as VS Code was started with, or ~/.claude.
export function defaultClaudeHome(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// The folder Headroom follows now.
export function claudeHome(): string {
    return active ?? defaultClaudeHome();
}

// Claude Code's own config file for a folder (null: the default): inside the folder when CLAUDE_CONFIG_DIR picks
// one, else ~/.claude.json beside ~/.claude.
export function configFileOf(dir: string | null): string {
    const d = dir ?? (process.env.CLAUDE_CONFIG_DIR || null);
    return d ? path.join(d, '.claude.json') : path.join(os.homedir(), '.claude.json');
}

// The config file of the folder Headroom follows now.
export function claudeConfigFile(): string {
    return configFileOf(active);
}
