// Marker files that make a reminder or alert show once, in one VS Code window: the first window to create the
// marker shows it. Doesn't import vscode, so the tests can run it.
import * as fs from 'fs';
import * as path from 'path';

export class OnceMarkers {
    constructor(private readonly dir: string) {
        fs.mkdirSync(dir, { recursive: true });
    }

    private file(id: string): string {
        return path.join(this.dir, encodeURIComponent(id));
    }

    has(id: string): boolean {
        return fs.existsSync(this.file(id));
    }

    // Deletes markers older than `maxAgeMs`: their alerts and reminders can't come again.
    prune(maxAgeMs: number, now = Date.now()): number {
        let removed = 0;
        let names: string[] = [];
        try {
            names = fs.readdirSync(this.dir);
        } catch {
            return 0;
        }
        for (const n of names) {
            const f = path.join(this.dir, n);
            try {
                if (now - fs.statSync(f).mtimeMs > maxAgeMs) {
                    fs.unlinkSync(f);
                    removed++;
                }
            } catch {
                // Gone already, or in use: the next start tries again.
            }
        }
        return removed;
    }

    // True for the first caller only, in any window. Only an existing marker means another caller was first: a folder
    // that has gone is made again, and a marker that can't be written lets the reminder or alert show rather than
    // silencing every one from then on.
    claim(id: string): boolean {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                fs.closeSync(fs.openSync(this.file(id), 'wx'));
                return true;
            } catch (e) {
                const code = (e as NodeJS.ErrnoException).code;
                if (code === 'EEXIST') return false;
                if (code !== 'ENOENT' || attempt > 0) return true;
                try {
                    fs.mkdirSync(this.dir, { recursive: true });
                } catch {
                    return true;
                }
            }
        }
        return true;
    }
}
