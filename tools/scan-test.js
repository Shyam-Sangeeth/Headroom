// Runs the scanner over the real session files (read-only) and prints every limit it finds.
// Usage: node tools/scan-test.js   (after npx tsc -p .)
const { Scanner } = require('../out/scanner');
const t0 = Date.now();
const s = new Scanner(() => undefined, () => {});
s.on('progress', () => {
    if (s.progress.total !== 0) return;
    setTimeout(() => {
        if (s.progress.total !== 0) return;
        const all = s.all();
        const limits = all.flatMap((f) => f.limits.map((l) => ({ ...l, title: f.customTitle || f.aiTitle || f.lastPrompt })));
        limits.sort((a, b) => a.hitAt - b.hitAt);
        console.log(`files ${all.length}, limits ${limits.length}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        for (const l of limits) {
            const f = (t) => (t ? new Date(t).toLocaleString('en-IN', { hour12: false }) : '-');
            console.log(`${f(l.hitAt)} | ${l.limitType ?? '?'} | resets ${f(l.resetsAt)} | ${l.outcome}${l.continuedVia ? ' via ' + l.continuedVia : ''} ${f(l.continuedAt)} | ${(l.title || '').slice(0, 40)}`);
        }
        s.dispose();
        process.exit(0);
    }, 500);
});
s.start();
