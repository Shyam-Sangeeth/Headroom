import * as fs from 'fs';
import * as path from 'path';

// Until 0.4.2 the extension was `shyam-sangeeth.headroom`. The Marketplace already had an extension named `headroom`,
// so from 0.4.2 it is `shyam-sangeeth.headroom-for-claude-code`. VS Code treats the two as different extensions:
// each has its own storage folder, and the old one's uninstall script would remove the hook the new one uses.
// No vscode import, so the tests can run it.
export const OLD_EXTENSION_ID = 'shyam-sangeeth.headroom';
export const EXTENSION_ID = 'shyam-sangeeth.headroom-for-claude-code';

// Copies the old ID's storage folder (scan cache, usage report, alert markers, other accounts' storage) into the new
// one, once: only while the new folder doesn't exist or is empty. Lock files stay behind. Returns whether it copied.
export function copyOldStorage(storageDir: string): boolean {
    const oldDir = path.join(path.dirname(storageDir), OLD_EXTENSION_ID);
    if (path.resolve(oldDir) === path.resolve(storageDir) || !fs.existsSync(oldDir)) return false;
    try {
        if (fs.existsSync(storageDir) && fs.readdirSync(storageDir).length > 0) return false;
        fs.cpSync(oldDir, storageDir, { recursive: true, filter: (src) => !src.endsWith('.lock') });
        return true;
    } catch {
        return false;
    }
}

const COPY = /^shyam-sangeeth\.(headroom|headroom-for-claude-code)-\d+\.\d+\.\d+/;

// For the uninstall script: whether Headroom stays installed under its other ID, in the same extensions folder as
// `ownFolder` (the folder of the copy being uninstalled). Then the hook and its script belong to that copy too and
// must stay. Folders VS Code has marked for removal (its `.obsolete` file) don't count.
export function otherCopyInstalled(ownFolder: string): boolean {
    const extensionsDir = path.dirname(ownFolder);
    const own = COPY.exec(path.basename(ownFolder).toLowerCase())?.[1];
    if (!own) return false;
    let obsolete: Record<string, unknown> = {};
    try {
        obsolete = JSON.parse(fs.readFileSync(path.join(extensionsDir, '.obsolete'), 'utf8'));
    } catch {
        // No such file: nothing is waiting to be removed.
    }
    try {
        return fs.readdirSync(extensionsDir).some((name) => {
            const id = COPY.exec(name.toLowerCase())?.[1];
            return id !== undefined && id !== own && !obsolete[name];
        });
    } catch {
        return false;
    }
}

// Whether a copy under the old ID is still in the extensions folder, also one VS Code has marked for removal: its
// uninstall script runs at the next full start of VS Code, before the folder goes.
export function oldCopyOnDisk(extensionsDir: string): boolean {
    try {
        return fs.readdirSync(extensionsDir).some((name) => COPY.exec(name.toLowerCase())?.[1] === 'headroom');
    } catch {
        return false;
    }
}

// The uninstall script of 0.4.1 and earlier takes the hook out of every Claude Code folder, at a full restart of
// VS Code some time after the old copy was uninstalled. So while the old copy is on disk, the new one notes where the
// hook is (once), and when the folder has gone it puts the hook back there (restoreHooks) and forgets the note.
const RESTORE_FILE = 'hook-restore.json';

export function noteHookedFolders(storageDir: string, folders: string[]): void {
    const file = path.join(storageDir, RESTORE_FILE);
    if (folders.length === 0 || fs.existsSync(file)) return;
    try {
        fs.mkdirSync(storageDir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(folders, null, 2));
    } catch {
        // Then nothing is put back: the README says to check the switch.
    }
}

// The folders to put the hook back in, once the old copy has gone; null while there's nothing to do yet.
export function hookRestoreDue(storageDir: string, extensionsDir: string): string[] | null {
    let folders: unknown;
    try {
        folders = JSON.parse(fs.readFileSync(path.join(storageDir, RESTORE_FILE), 'utf8'));
    } catch {
        return null;
    }
    if (oldCopyOnDisk(extensionsDir)) return null;
    return Array.isArray(folders) ? folders.filter((d): d is string => typeof d === 'string') : [];
}

// After the restore, or when the user turns the switch on or off themselves (their choice wins).
export function forgetHookRestore(storageDir: string): void {
    try {
        fs.rmSync(path.join(storageDir, RESTORE_FILE), { force: true });
    } catch {
        // Tried again next time.
    }
}
