import * as fs from 'fs';
import * as path from 'path';
import { hookDir, hookFolders, removeHook } from './autoContinueHook';
import { setActiveConfigDir } from './claudeDir';
import { otherCopyInstalled } from './oldCopy';

// VS Code runs this (package.json "vscode:uninstall") once the extension is fully uninstalled, after a restart.
// It takes Headroom's auto-continue hook out of Claude Code's settings.json and deletes the copied script and its
// log, in every account's Claude Code folder it installed them in (hookFolders), the default one last, since that's
// where the list of the others is kept. Claude Code's own autoContinueAtUsageLimit setting stays: it still works in
// the terminal.
function clean(): void {
    try {
        removeHook();
    } catch {
        // A settings file that isn't plain JSON is left alone.
    }
    try {
        fs.rmSync(hookDir(), { recursive: true, force: true });
    } catch {
        // Best effort.
    }
}

// Headroom installed under its other extension ID (see oldCopy.ts) uses the same hook, so it stays.
if (!otherCopyInstalled(path.join(__dirname, '..'))) {
    for (const dir of hookFolders()) {
        setActiveConfigDir(dir);
        clean();
    }
    setActiveConfigDir(null);
    clean();
}
