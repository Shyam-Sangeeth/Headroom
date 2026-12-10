// When processes started, to tell whether a pid still belongs to the process that wrote it down. No vscode import.
import { execFile } from 'child_process';

// Windows only: each running pid's start as a FILETIME (100 ns steps since 1601, UTC), as a decimal string. Claude Code
// writes the same figure as `procStart` beside each Remote Control link in ~/.claude.json (checked on 2026-12-11: equal
// to Get-Process's StartTime.ToFileTimeUtc() for the live link's claude process). A pid missing from the result has no
// process, or one whose start Windows won't tell (a protected system process). Resolves to null when PowerShell fails
// or times out: that says nothing about the processes, and must not read as "none of them is running".
export function processStarts(pids: number[], timeoutMs = 15_000): Promise<Map<number, string> | null> {
    const ids = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
    if (process.platform !== 'win32' || ids.length === 0) return Promise.resolve(new Map());
    // `exit 0`: a pid with no process is an error to Get-Process, which would make PowerShell exit 1 and read as a failure.
    const script = `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { try { "$($_.Id) $($_.StartTime.ToFileTimeUtc())" } catch {} }; exit 0`;
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: timeoutMs }, (err, stdout) => {
            resolve(err ? null : parseProcessStarts(String(stdout ?? '')));
        });
    });
}

// "<pid> <filetime>" per line.
export function parseProcessStarts(text: string): Map<number, string> {
    const out = new Map<number, string>();
    for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
        if (m) out.set(Number(m[1]), m[2]);
    }
    return out;
}
