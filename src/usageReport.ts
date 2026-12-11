import * as fs from 'fs';
import * as path from 'path';

// What Claude Code's /usage prints besides the percentages, saved from the dashboard's background runs:
//  - its tips, "What's contributing to your usage?", per period ("Last 24h", "Last 7d"): the share of your usage each
//    tip applies to, e.g. "76%  Start fresh when you switch tasks · run /clear";
//  - its warning that the sign-in ends soon ("Warning: this sign-in ends between 2026-12-20 and 2026-12-23 ...").
export interface UsageTip {
    percent: number;
    text: string;
    detail: string | null;
}

export interface UsagePeriod {
    label: string;              // "Last 24h"
    summary: string;            // "412 requests · 5 sessions"
    tips: UsageTip[];
    notes: string[];            // other lines, such as "Top skills: /dataviz 4%"
}

export interface UsageReport {
    at: number;                 // when /usage ran (ms)
    signInWarning: string | null;
    periods: UsagePeriod[];
}

export function parseUsageReport(stdout: string, stderr: string, at: number): UsageReport {
    const warning = /Warning:\s*(this sign-in ends[^\r\n]*)/i.exec(`${stderr}\n${stdout}`);
    const periods: UsagePeriod[] = [];
    let current: UsagePeriod | null = null;
    for (const raw of stdout.split(/\r?\n/)) {
        const line = raw.trim();
        const head = /^(Last [^·]+?)\s*·\s*(.+)$/.exec(line);
        if (head) {
            current = { label: head[1], summary: head[2], tips: [], notes: [] };
            periods.push(current);
            continue;
        }
        if (!current || line === '') continue;
        const tip = /^(\d+(?:\.\d+)?)%\s+(.+)$/.exec(line);
        if (tip) {
            const [text, ...rest] = tip[2].split(/\s+·\s+/);
            current.tips.push({ percent: Number(tip[1]), text, detail: rest.length ? rest.join(' · ') : null });
        } else {
            current.notes.push(line);
        }
    }
    return { at, signInWarning: warning ? warning[1].trim() : null, periods };
}

// Shared by every VS Code window: the window that runs /usage writes it, the others read it.
export function reportPath(storageDir: string): string {
    return path.join(storageDir, 'usage-report.json');
}

export function readUsageReport(storageDir: string): UsageReport | null {
    try {
        return JSON.parse(fs.readFileSync(reportPath(storageDir), 'utf8'));
    } catch {
        return null;
    }
}

export function writeUsageReport(storageDir: string, report: UsageReport): void {
    fs.mkdirSync(storageDir, { recursive: true });
    const file = reportPath(storageDir);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(report), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
}

// While the report says the sign-in ends soon, /usage runs again this often at most, when it has reason to.
export const SIGN_IN_RECHECK_MS = 5 * 60_000;

// Whether to run /usage again for a sign-in warning: Claude Code rewrites ~/.claude.json when you sign in (and as it
// works), so a change to it since the report (`configChangedAt`, ms) may mean the warning is gone. Without this the
// banner stayed up to an hour after signing in again. The second's margin keeps the run's own write of the file
// (just before the report is saved) from counting.
export function signInRecheck(report: UsageReport | null, configChangedAt: number): boolean {
    return !!report?.signInWarning && configChangedAt > report.at + 1000;
}

// /usage's tips and sign-in warning come only from the background runs, so one runs when the last report is this old.
export const REPORT_MAX_AGE_MS = 60 * 60_000;
// How old the plan-limit figures may get when Claude Code hasn't replied since they were saved.
export const IDLE_MAX_AGE_MS = 30 * 60_000;

// What the background /usage run's schedule depends on. Times in ms.
export interface UsageRunInput {
    intervalMs: number;         // headroom.refreshUsageMinutes (the caller handles 0, off)
    fetchedAt: number | null;   // when Claude Code saved the figures
    lastReplyAt: number;        // the latest Claude Code reply on this PC
    reportAt: number | null;    // when the last background run saved its report
    recheck: boolean;           // signInRecheck: the sign-in warning may be gone
    apiBilling: boolean;        // no plan-limit figures to keep fresh
    stopped?: boolean;          // a limit has stopped a chat and isn't lifted: watch for an early reset (liftedAt)
}

// When a run is due: for the figures (null with API billing), and for the report (tips and the sign-in warning). 0
// means now. The figures are due after the set minutes when Claude Code has replied since they were saved, else
// after IDLE_MAX_AGE_MS: with no use since, only claude.ai or another device can change them.
export function usageRunDue(i: UsageRunInput): { figuresAt: number | null; reportAt: number } {
    // While a limit has stopped a chat there's no use to wait for, but the limit can be lifted early (a free reset):
    // the set minutes then, so the lift shows within them.
    const idle = i.fetchedAt !== null && i.lastReplyAt <= i.fetchedAt && !i.stopped;
    const maxAge = idle ? Math.max(i.intervalMs, IDLE_MAX_AGE_MS) : i.intervalMs;
    return {
        figuresAt: i.apiBilling ? null : i.fetchedAt === null ? 0 : i.fetchedAt + maxAge,
        reportAt: i.reportAt === null || i.recheck ? 0 : i.reportAt + REPORT_MAX_AGE_MS,
    };
}

// The gap the lock keeps between runs: the set minutes for the figures; for the report alone, SIGN_IN_RECHECK_MS
// while a sign-in warning may be gone, else an hour (a failing run then can't start Claude Code every few minutes).
export function usageRunGap(i: UsageRunInput, figuresDue: boolean): number {
    return figuresDue ? i.intervalMs : i.recheck ? SIGN_IN_RECHECK_MS : REPORT_MAX_AGE_MS;
}

// When the next runs will start, for the countdowns beside "Updated at": the due time, held back by the lock when a
// run (in any window) started less than its gap ago. The figures' run also brings a new report. The background check
// runs once a minute, so a run starts up to a minute after these times.
export function nextUsageRuns(i: UsageRunInput, lockAt: number | null): { figures: number | null; report: number } {
    const due = usageRunDue(i);
    const held = (at: number, gap: number) => (lockAt === null ? at : Math.max(at, lockAt + gap));
    const figures = due.figuresAt === null ? null : held(due.figuresAt, usageRunGap(i, true));
    const report = held(due.reportAt, usageRunGap(i, false));
    return { figures, report: figures === null ? report : Math.min(figures, report) };
}
