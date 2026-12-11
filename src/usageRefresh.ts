import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { nextUsageRuns, parseUsageReport, readUsageReport, signInRecheck, UsageRunInput, usageRunDue, usageRunGap, writeUsageReport } from './usageReport';
import { configChangedAt } from './claudeUsage';
import { configFileOf } from './claudeDir';

// Keeps the plan-limit figures fresh. Claude Code saves them in ~/.claude.json only when it checks your usage, and
// that can be long ago when you haven't used it for a while. When they're older than the set number of minutes, this
// runs Claude Code's own /usage, non-interactively: `claude -p /usage --no-session-persistence`. Claude Code answers
// that command itself (it asks Anthropic for the figures and saves them), so nothing goes to the model, no tokens
// are used, and no session is saved. The dashboard sees the new figures through its watch on ~/.claude.json.
export class UsageRefresher {
    running = false;
    lastRunAt = 0;
    lastError: string | null = null;
    private readonly lockFile: string;
    private child: ChildProcess | undefined;

    // `apiBilling`: with API billing there are no plan-limit figures, so it runs only for /usage's tips.
    // `configDir`: the account's Claude Code folder (null: the default one), so /usage reads and saves that account's
    // figures. Each account has its own `storageDir` (its report and lock).
    constructor(
        private readonly storageDir: string,
        private readonly onChange: () => void,
        private readonly apiBilling: () => boolean = () => false,
        private readonly configDir: string | null = null,
        // True while the account runs through a cloud provider (provider.ts): no /usage runs at all.
        private readonly off: () => boolean = () => false,
    ) {
        this.lockFile = path.join(storageDir, 'usage-refresh.lock');
    }

    // 0 turns it off; anything else is at least a minute, so a fraction can't make it ask Anthropic every minute.
    private minutes(): number {
        const m = Number(vscode.workspace.getConfiguration('headroom').get<number>('refreshUsageMinutes', 5)) || 0;
        return m <= 0 ? 0 : Math.max(1, m);
    }

    private claudeExe(): string {
        return claudeExecutable();
    }

    // Only one VS Code window runs it, and not more often than the set minutes: the first to take the lock file. A
    // stale lock is moved aside before it's taken again: when two windows find it stale at once, only one move works.
    // The lock moved aside is checked again, since another window may have taken a fresh one in between: that one goes
    // back.
    private claim(intervalMs: number): boolean {
        let age: number | null = null;
        try {
            age = Date.now() - fs.statSync(this.lockFile).mtimeMs;
        } catch {
            // No lock yet.
        }
        if (age !== null) {
            if (age < intervalMs) return false;
            const aside = `${this.lockFile}.${process.pid}`;
            try {
                fs.renameSync(this.lockFile, aside);
                if (Date.now() - fs.statSync(aside).mtimeMs < intervalMs) {
                    try {
                        fs.renameSync(aside, this.lockFile);
                    } catch {
                        fs.rmSync(aside, { force: true });
                    }
                    return false;
                }
                fs.unlinkSync(aside);
            } catch {
                return false; // another window took it first
            }
        }
        try {
            fs.mkdirSync(this.storageDir, { recursive: true });
            fs.closeSync(fs.openSync(this.lockFile, 'wx'));
            return true;
        } catch {
            return false;
        }
    }

    // Runs /usage when it's due (usageRunDue in usageReport.ts, which the countdowns beside "Updated at" use too).
    // Called every minute.
    maybeRun(fetchedAt: number | null, lastReplyAt: number, stopped = false): void {
        const input = this.input(fetchedAt, lastReplyAt, stopped);
        if (!input || this.running) return;
        const due = usageRunDue(input);
        const now = Date.now();
        const figuresDue = due.figuresAt !== null && now >= due.figuresAt;
        if (!figuresDue && now < due.reportAt) return;
        if (!this.claim(usageRunGap(input, figuresDue))) return;
        this.run();
    }

    // When the next runs start, for the countdowns: null when the refresh is off.
    nextRuns(fetchedAt: number | null, lastReplyAt: number, stopped = false): { figures: number | null; report: number } | null {
        const input = this.input(fetchedAt, lastReplyAt, stopped);
        if (!input) return null;
        let lockAt: number | null = null;
        try {
            lockAt = fs.statSync(this.lockFile).mtimeMs;
        } catch {
            // No run yet.
        }
        return nextUsageRuns(input, lockAt);
    }

    private input(fetchedAt: number | null, lastReplyAt: number, stopped: boolean): UsageRunInput | null {
        const minutes = this.minutes();
        if (minutes === 0 || this.off()) return null;
        const report = readUsageReport(this.storageDir);
        return {
            intervalMs: minutes * 60_000,
            fetchedAt,
            lastReplyAt,
            reportAt: report?.at ?? null,
            // A sign-in warning is checked again soon after ~/.claude.json changes, so the banner goes once you sign in.
            recheck: signInRecheck(report, configChangedAt(configFileOf(this.configDir))),
            apiBilling: this.apiBilling(),
            stopped,
        };
    }

    // For a new limit stop: runs at once, but not more than once a minute across all windows.
    runNow(): void {
        if (this.minutes() === 0 || this.running || this.apiBilling() || this.off()) return;
        if (this.claim(60_000)) this.run();
    }

    // The banner's "Check again": runs at once, but not more than once a minute across all windows. False when a check
    // ran (or is running) in the last minute, so its result is already the latest.
    checkNow(): boolean {
        if (this.running || this.off()) return true;
        if (!this.claim(60_000)) return false;
        this.run();
        return true;
    }

    // VS Code is closing the window: stop a run still going.
    dispose(): void {
        this.child?.kill();
    }

    run(): void {
        if (this.running) return;
        this.running = true;
        this.lastRunAt = Date.now();
        this.lastError = null;
        this.onChange();
        const done = (error: string | null) => {
            if (!this.running) return;
            this.running = false;
            this.lastError = error;
            clearTimeout(timer);
            this.child = undefined;
            this.onChange();
        };
        // No shell: a shell such as Git Bash would turn "/usage" into a file path.
        const child = spawn(this.claudeExe(), ['-p', '/usage', '--no-session-persistence'], {
            // The home folder: Claude Code makes a folder under ~/.claude/projects for each folder it starts in, and
            // the home folder has one already.
            cwd: os.homedir(),
            // The account's folder, when it isn't the default one VS Code was started with.
            env: this.configDir === null ? process.env : { ...process.env, CLAUDE_CONFIG_DIR: this.configDir },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.child = child;
        const timer = setTimeout(() => {
            child.kill();
            done('Claude Code took too long to answer.');
        }, 120_000);
        child.on('error', (e) => done(`Couldn't start Claude Code: ${e.message}`));
        // Keep what it prints (a few KB): its tips, and on the error stream any warning about the sign-in.
        let out = '';
        let err = '';
        child.stdout?.setEncoding('utf8').on('data', (d: string) => (out = (out + d).slice(-64_000)));
        child.stderr?.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-16_000)));
        child.on('close', (code) => {
            if (code === 0) {
                try {
                    writeUsageReport(this.storageDir, parseUsageReport(out, err, Date.now()));
                } catch {
                    // The figures still updated; the tips wait for the next run.
                }
            }
            done(code === 0 ? null : `Claude Code stopped with exit code ${code}.`);
        });
    }
}

// Claude Code's program: the copy inside the Claude Code extension, or `claude` on the PATH. Also what the Accounts
// tab's sign-in terminal runs.
export function claudeExecutable(): string {
    const ext = vscode.extensions.getExtension('anthropic.claude-code');
    if (ext) {
        const exe = path.join(ext.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
        if (fs.existsSync(exe)) return exe;
    }
    return 'claude';
}
