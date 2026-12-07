// Prints the Usage tab's figures and estimates from the real files (read-only), as the extension computes them.
// Usage: node tools/usage-test.js   (after npx tsc -p .)
const { Scanner, tokensOf } = require('../out/scanner');
const { readUsage } = require('../out/claudeUsage');
const { windowView, HOUR, DAY } = require('../out/usageMath');
const s = new Scanner(() => undefined, () => {});
s.on('progress', () => {
    if (s.progress.total) return;
    setTimeout(() => {
        if (s.progress.total) return;
        const buckets = new Map();
        for (const f of s.all())
            for (const [k, t] of Object.entries(tokensOf(f))) {
                const cur = buckets.get(+k);
                if (cur) t.forEach((v, i) => (cur[i] += v));
                else buckets.set(+k, [...t]);
            }
        let latest;
        for (const f of s.all()) if ((f.recent.at(-1)?.at ?? 0) > (latest?.recent.at(-1)?.at ?? 0)) latest = f;
        const replyCost = latest.recent.reduce((a, r) => a + r.cost, 0) / latest.recent.length;
        const u = readUsage();
        console.log('as of', new Date(u.fetchedAt).toLocaleTimeString(), '| latest conversation', latest.sessionId, 'reply cost $' + replyCost.toFixed(4));
        for (const [w, len, rate] of [[u.fiveHour, 5 * HOUR, HOUR], [u.weekly, 7 * DAY, DAY]]) {
            const v = windowView(w, len, rate, u.fetchedAt, buckets, replyCost);
            console.log(`${v.label}: ${v.percent}% (${v.precise}) used | tokens used ${v.tokens.slice(0, 3).reduce((a, b) => a + b)} | replies ${v.tokens[4]} | left at pace ${Math.round(v.leftAtPace)} | lasts until reset ${v.lastsUntilReset} | runs out at ${v.runsOutAt === null ? "-" : new Date(v.runsOutAt).toLocaleTimeString()} | chart ends ${new Date(v.projection[1][0]).toLocaleTimeString()} at ${v.projection[1][1].toFixed(1)}% | replies left ${v.repliesLeft === null ? '-' : Math.round(v.repliesLeft)}`);
        }
        s.dispose();
        process.exit(0);
    }, 500);
});
s.start();
