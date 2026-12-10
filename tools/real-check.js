// Prints what each tab would show from your real Claude Code files, and how long each part takes to work out.
// Read-only: it never writes the session files or ~/.claude.json, and keeps no scan cache.
// Usage: node tools/real-check.js [usage|cache|limits|all]   (after npm run compile)
const os = require('os');
const path = require('path');
const out = path.join(__dirname, '..', 'out');
const { Scanner } = require(path.join(out, 'scanner'));
const { readUsage, readAccount, remoteControlLinks } = require(path.join(out, 'claudeUsage'));
const { usageView, limitsView, limitAlerts, cacheWarning } = require(path.join(out, 'usageView'));
const { pausedLimits, limitHistory, pausedStatus } = require(path.join(out, 'limitList'));
const { cacheStates, chatList, DAY } = require(path.join(out, 'usageMath'));

const which = process.argv[2] || 'all';
const show = (part) => which === 'all' || which === part;
const time = (fn) => {
    const t = process.hrtime.bigint();
    const value = fn();
    return [value, Number(process.hrtime.bigint() - t) / 1e6];
};
const when = (t) => (t ? new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`);

const started = Date.now();
const s = new Scanner(() => undefined, () => {});
s.on('progress', () => {
    if (s.progress.total !== 0) return;
    const files = s.all();
    const now = Date.now();
    const snap = readUsage();
    const account = readAccount();
    const [v, viewMs] = time(() => usageView(files, snap, null, os.homedir(), now));
    const [, limitsMs] = time(() => limitsView(snap, files, now));
    console.log(`${files.length} files read in ${((Date.now() - started) / 1000).toFixed(1)} s | usageView ${viewMs.toFixed(1)} ms, limitsView ${limitsMs.toFixed(1)} ms | state ${Math.round(JSON.stringify(v).length / 1024)} KB`);
    console.log(`Account: ${account.billing}${account.plan ? `, ${account.plan}` : ''} | figures from ${when(snap?.fetchedAt)}`);

    if (show('usage')) {
        console.log('\n== Usage');
        for (const w of [v.snapshot?.fiveHour, v.snapshot?.weekly].filter(Boolean)) {
            console.log(`${w.label}: ${w.percent}% used, resets ${when(w.resetsAt)} | runs out ${when(w.runsOutAt)} | replies left ${w.repliesLeft === null ? '-' : Math.round(w.repliesLeft)}${w.reachedAt ? ` | reached ${when(w.reachedAt)}` : ''}`);
            const f = w.forecast;
            if (f) console.log(`  forecast from ${f.weeks} weeks: at the reset ${f.low.at(-1)[1].toFixed(0)} / ${f.mid.at(-1)[1].toFixed(0)} / ${f.high.at(-1)[1].toFixed(0)}% | usual Mon..Sun ${f.usualDays.map((d) => d.toFixed(1)).join(' ')}`);
        }
        console.log(`Tokens used per day: ${v.days.map((d) => k(d.tokens[0] + d.tokens[1] + d.tokens[2])).join(' ')}`);
        console.log(`Where tokens went (7 days): ${v.spend.week.slice(0, 6).map((x) => `${x.key} ${k(x.used)}`).join(', ')}`);
        for (const g of v.spend.week.filter((x) => x.items.length)) {
            console.log(`    ${g.key} ${k(g.used)} $${g.cost.toFixed(2)}: ${g.items.slice(0, 6).map((i) => `${i.name} ${k(i.used)} $${i.cost.toFixed(2)}`).join(', ')}`);
        }
        const m = v.models;
        for (const p of m.periods) {
            const month = p.coveredMs > 0 ? (p.cost * 30 * DAY) / p.coveredMs : 0;
            console.log(`Cost ${p.key}: $${p.cost.toFixed(2)}, ${p.requests} requests, ${(p.coveredMs / DAY).toFixed(1)} days covered, $${month.toFixed(0)} a month${m.plan ? ` (${(month / m.plan.price).toFixed(1)}x ${m.plan.name} at $${m.plan.price})` : ''}`);
            for (const r of p.rows) console.log(`    ${r.name}: ${r.requests} requests (${r.subagentRequests} subagent), ${r.cost === null ? 'price unknown' : `$${r.cost.toFixed(2)}`}`);
        }
        console.log('Biggest requests:');
        for (const r of v.biggest) console.log(`    ${when(r.at)} ${(r.share * 100).toFixed(1)}% ${r.feed}${r.gapMs ? ` after ${Math.round(r.gapMs / 60000)}m` : ''}${r.subagent ? ' (subagent)' : ''} | ${k(r.used)} | ${r.project}`);
    }

    if (show('rc')) {
        // The RC tab (beta): the main account's links only, as this script reads one Claude folder.
        const links = remoteControlLinks();
        const [chats, rcMs] = time(() => chatList(files, os.homedir(), links, now));
        console.log(`RC: ${chats.length} chats in 30 days (${rcMs.toFixed(1)} ms), links ${links === null ? "can't be read" : `open: ${links.size}`}, Remote Control on in ${chats.filter((c) => c.remote).length}`);
        for (const c of chats.slice(0, 10)) console.log(`    ${when(c.lastAt)} ${c.remote ? '[RC] ' : ''}${c.title.slice(0, 50)} (${c.project})`);
    }

    if (show('cache')) {
        console.log('\n== Cache');
        for (const c of v.caches) console.log(`    ${c.title.slice(0, 50)} (${c.project}): expires ${when(c.expiresAt)}, context ${k(c.context)}`);
        for (const c of v.contexts) console.log(`    ${c.title.slice(0, 50)}: ${k(c.context)} of ${c.window ? k(c.window) : '?'} on ${c.model ?? '?'}`);
        console.log(`Status bar: ${JSON.stringify(cacheWarning(cacheStates(files, now, DAY, os.homedir()), now)?.text ?? null)}`);
    }

    if (show('limits')) {
        console.log('\n== Limits');
        const paused = pausedLimits(files, new Set(), now, () => false);
        for (const p of paused) console.log(`    waiting: ${p.title.slice(0, 50)} | ${p.limitLabel}, resets ${when(p.resetsAt)}`);
        for (const h of limitHistory(files, now - 7 * DAY, () => false)) console.log(`    history: ${when(h.hitAt)} ${h.limitLabel}${h.hits > 1 ? ` x${h.hits}` : ''} | ${h.outcome}`);
        console.log(`Status bar: ${JSON.stringify(pausedStatus(paused, now)?.text ?? null)}`);
        console.log(`Alerts now: ${JSON.stringify(limitAlerts(limitsView(snap, files, now), now).map((a) => a.message))}`);
    }
    s.dispose();
    process.exit(0);
});
s.start();
