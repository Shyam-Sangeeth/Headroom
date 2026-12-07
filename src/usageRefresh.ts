import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseUsageReport, readUsageReport, signInRecheck, SIGN_IN_RECHECK_MS, writeUsageReport } from './usageReport';
import { configChangedAt } from './claudeUsage';

// /usage's tips and sign-in warning come only from these runs, so it also runs when its last report is this old.
const REPORT_MAX_AGE_MS = 60 * 60_000;
// How old the figures may get when Claude Code hasn't replied since they were saved.
const IDLE_MINUTES = 30;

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
    constructor(private readonly storageDir: string, private readonly onChange: () => void, private readonly apiBilling: () => boolean = () => false) {
        this.lockFile = path.join(storageDir, 'usage-refresh.lock');
    }

    // 0 turns it off; anything else is at least a minute, so a fraction can't make it ask Anthropic every minute.
    private minutes(): number {
        const m = Number(vscode.workspace.getConfiguration('headroom').get<number>('refreshUsageMinutes', 5)) || 0;
        return m <= 0 ? 0 : Math.max(1, m);
    }

    // Claude Code's program: the copy inside the Claude Code extension, or `claude` on the PATH.
    private claudeExe(): string {
        const ext = vscode.extensions.getExtension('anthropic.claude-code');
        if (ext) {
            const exe = path.join(ext.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
            if (fs.existsSync(exe)) return exe;
        }
        return 'claude';
    }

    // Only one VS Code window runs it, and not more often than the set minutes: the first to take the lock file. A
    // stale lock is moved aside before it's taken again: when two windows find it stale at once, only one move works.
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

    // Runs /usage when the figures saved at `fetchedAt` are too old. Called every minute. They're too old after the
    // set minutes (5) when Claude Code has replied since they were saved (`lastReplyAt`), so they lag your use by at
    // most that. With no use since, they can only change through claude.ai or another device, so then every
    // IDLE_MINUTES (30) is enough, and spares Anthropic needless requests.
    maybeRun(fetchedAt: number | null, lastReplyAt: number): void {
        const minutes = this.minutes();
        if (minutes === 0 || this.running) return;
        const interval = minutes * 60_000;
        const report = readUsageReport(this.storageDir);
        const maxAge = fetchedAt !== null && lastReplyAt <= fetchedAt ? Math.max(interval, IDLE_MINUTES * 60_000) : interval;
        const figuresFresh = this.apiBilling() || (fetchedAt !== null && Date.now() - fetchedAt < maxAge);
        const reportFresh = report !== null && Date.now() - report.at < REPORT_MAX_AGE_MS;
        // A sign-in warning is checked again soon after ~/.claude.json changes, so the banner goes once you sign in.
        const recheck = signInRecheck(report, configChangedAt());
        if (figuresFresh && reportFresh && !recheck) return;
        // For the tips alone, at most once an hour: with API billing /usage may have no tips to give, and a failing
        // run would otherwise start Claude Code again every few minutes.
        if (!this.claim(!figuresFresh ? interval : recheck ? SIGN_IN_RECHECK_MS : REPORT_MAX_AGE_MS)) return;
        this.run();
    }

    // For a new limit stop: runs at once, but not more than once a minute across all windows.
    runNow(): void {
        if (this.minutes() === 0 || this.running || this.apiBilling()) return;
        if (this.claim(60_000)) this.run();
    }

    // The banner's "Check again": runs at once, but not more than once a minute across all windows. False when a check
    // ran (or is running) in the last minute, so its result is already the latest.
    checkNow(): boolean {
        if (this.running) return true;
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
