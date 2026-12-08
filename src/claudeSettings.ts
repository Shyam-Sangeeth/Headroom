import * as fs from 'fs';
import * as path from 'path';
import { claudeHome } from './scanner';

// Claude Code's own user settings file. "autoContinueAtUsageLimit" is a documented setting there ("When a
// claude.ai usage limit stops your session, wait for the limit to reset and continue the task automatically"),
// but the VS Code panel's /config doesn't offer it, so the dashboard does.
export const AUTO_CONTINUE_KEY = 'autoContinueAtUsageLimit';

export type Settings = Record<string, any>;

// `dir`: an account's Claude Code folder, when it isn't the one Headroom follows.
export function settingsPath(dir: string = claudeHome()): string {
    return path.join(dir, 'settings.json');
}

// The file's contents, {} when it doesn't exist. Throws when it isn't a plain JSON object (comments, for instance).
export function readSettings(dir?: string): Settings {
    const file = settingsPath(dir);
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (text.trim() === '') return {};
    const parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} doesn't hold a JSON object.`);
    return parsed;
}

// Reads the file, lets `change` edit it, and writes it back only if `change` returns true. Everything `change`
// leaves alone is kept. Refuses a file that isn't plain JSON rather than rewriting it.
export function updateSettings(change: (data: Settings) => boolean): void {
    const data = readSettings();
    if (!change(data)) return;
    // A settings file that is a link (a dotfiles setup) is written where it points, so the link stays.
    let file = settingsPath();
    try {
        file = fs.realpathSync(file);
    } catch {
        // Not there yet.
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.headroom.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
}

// true / false when set, null when the file doesn't set it.
export function readAutoContinue(dir?: string): boolean | null {
    try {
        const v = readSettings(dir)[AUTO_CONTINUE_KEY];
        return typeof v === 'boolean' ? v : null;
    } catch {
        return null;
    }
}

export function writeAutoContinue(on: boolean): void {
    updateSettings((data) => {
        if (data[AUTO_CONTINUE_KEY] === on) return false;
        data[AUTO_CONTINUE_KEY] = on;
        return true;
    });
}

export function watchSettings(onChange: () => void): { dispose(): void } {
    const file = settingsPath();
    const listener = () => onChange();
    fs.watchFile(file, { interval: 2000 }, listener);
    return { dispose: () => fs.unwatchFile(file, listener) };
}
