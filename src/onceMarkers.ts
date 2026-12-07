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

    // True for the first caller only, in any window.
    claim(id: string): boolean {
        try {
            fs.closeSync(fs.openSync(this.file(id), 'wx'));
            return true;
        } catch {
            return false;
        }
    }
}
