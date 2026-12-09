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
