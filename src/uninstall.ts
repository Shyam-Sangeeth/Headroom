import * as fs from 'fs';
import { hookDir, removeHook } from './autoContinueHook';

// VS Code runs this (package.json "vscode:uninstall") once the extension is fully uninstalled, after a restart.
// It takes Headroom's auto-continue hook out of Claude Code's settings.json and deletes the copied script and its
// log. Claude Code's own autoContinueAtUsageLimit setting stays: it still works in the terminal.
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
