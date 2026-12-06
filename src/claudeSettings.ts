import * as fs from 'fs';
import * as path from 'path';
import { claudeHome } from './scanner';

// Claude Code's own user settings file. "autoContinueAtUsageLimit" is a documented setting there ("When a
// claude.ai usage limit stops your session, wait for the limit to reset and continue the task automatically"),
// but the VS Code panel's /config doesn't offer it, so the dashboard does.
export const AUTO_CONTINUE_KEY = 'autoContinueAtUsageLimit';

export function settingsPath(): string {
    return path.join(claudeHome(), 'settings.json');
}

// true / false when set, null when the file doesn't set it.
export function readAutoContinue(): boolean | null {
    try {
        const data = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
        const v = data?.[AUTO_CONTINUE_KEY];
        return typeof v === 'boolean' ? v : null;
    } catch {
        return null;
    }
}

// Changes only this one key and keeps everything else in the file. Refuses a file that isn't plain JSON (comments,
// for instance) rather than rewriting it.
export function writeAutoContinue(on: boolean): void {
    const file = settingsPath();
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    let data: Record<string, unknown> = {};
    if (text.trim() !== '') {
        const parsed = JSON.parse(text.replace(/^﻿/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error(`${file} doesn't hold a JSON object.`);
        }
        data = parsed;
    }
    data[AUTO_CONTINUE_KEY] = on;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.claude-dashboard.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
}

export function watchSettings(onChange: () => void): { dispose(): void } {
    const file = settingsPath();
    const listener = () => onChange();
    fs.watchFile(file, { interval: 2000 }, listener);
    return { dispose: () => fs.unwatchFile(file, listener) };
}
