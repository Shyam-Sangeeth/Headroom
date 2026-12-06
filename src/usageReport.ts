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
