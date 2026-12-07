// What the extension shows: the Limits tab's lists, the status bar text, the limit alerts, and the once-only markers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { pausedLimits, limitHistory, findLimit, pausedStatus, formatLeft, limitLabel, reminderText, reminderDueAt, reminderDueNow, REMIND_LATE_MS, PAUSED_WINDOW_MS } = require('../out/limitList');
const { limitAlerts, alertNotice, cacheWarning, latestReplyCost, lastSevenDays, usageView, biggestRequests, tokenBuckets, CACHE_WARN_MS } = require('../out/usageView');
const { BUCKET_MS } = require('../out/scanner');
const { OnceMarkers } = require('../out/onceMarkers');
const { HOUR, DAY, limitWindowKey } = require('../out/usageMath');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const now = Date.now();
const nowhere = () => false;
const limit = (o) => ({ id: 'l', sessionId: 's', message: '', cwd: 'C:/proj', continuedAt: null, continuedVia: null, outcome: 'waiting', limitType: 'five_hour', hitAt: now - HOUR, resetsAt: now + HOUR, ...o });
const session = (o) => ({ file: 'C:/x/projects/C--proj/s.jsonl', customTitle: null, aiTitle: 'Fix the build', lastPrompt: null, mtimeMs: now, limits: [], recent: [], ...o });

test('paused: each session\'s last stop, if it is still waiting, sorted by reset', () => {
    const files = [
        session({ limits: [limit({ id: 'a1', outcome: 'you' }), limit({ id: 'a2', resetsAt: now + 2 * HOUR })] }),
        session({ limits: [limit({ id: 'b1', resetsAt: now + 30 * MIN })] }),
        session({ limits: [limit({ id: 'c1', outcome: 'automatic' })] }),
        session({ limits: [limit({ id: 'd1', hitAt: now - PAUSED_WINDOW_MS - MIN })] }),
        session({ limits: [limit({ id: 'e1' })] }),
    ];
    const ids = pausedLimits(files, new Set(['e1']), now, nowhere).map((p) => p.id);
    assert.deepEqual(ids, ['b1', 'a2'], 'continued, too old and dismissed stops are left out');
});

test('history: retries before the same reset make one entry with a count', () => {
    const files = [
        session({
            limits: [
                limit({ id: 'x1', hitAt: now - 3 * HOUR, outcome: 'you' }),
                limit({ id: 'x2', hitAt: now - 2 * HOUR, outcome: 'automatic' }),
                limit({ id: 'x3', hitAt: now - 10 * MIN, resetsAt: now + 5 * HOUR }),
            ],
        }),
        session({ mtimeMs: now - 9 * DAY, limits: [limit({ id: 'old', hitAt: now - 9 * DAY })] }),
    ];
    const h = limitHistory(files, now - 7 * DAY, nowhere);
    assert.deepEqual(h.map((l) => [l.id, l.hits, l.outcome]), [['x3', 1, 'waiting'], ['x2', 2, 'automatic']]);
    assert.equal(h[1].hitAt, now - 3 * HOUR, 'the entry starts at the first stop');
});

test('a view carries the title, project and window', () => {
    const files = [session({ aiTitle: 'x'.repeat(120), limits: [limit({ id: 'v' })] })];
    const v = findLimit(files, 'v', (cwd) => cwd === 'C:/proj');
    assert.equal(v.title.length, 90);
    assert.equal(v.project, 'proj');
    assert.equal(v.inThisWindow, true);
    assert.equal(v.limitLabel, '5-hour limit');
    assert.equal(findLimit(files, 'nope', nowhere), undefined);
});

test('limit labels', () => {
    assert.equal(limitLabel(limit({ limitType: 'seven_day_overage_included' })), 'Weekly limit');
    assert.equal(limitLabel(limit({ limitType: 'seven_day_opus' })), 'Weekly Opus limit');
    assert.equal(limitLabel(limit({ limitType: null, message: "You've hit your monthly spend limit" })), 'Monthly spend limit');
    assert.equal(limitLabel(limit({ limitType: null, message: '' })), 'Usage limit');
});

test('status bar: a countdown to the next reset, then ready to continue', () => {
    assert.equal(pausedStatus([], now), null);
    const views = pausedLimits([session({ limits: [limit({ id: 'p', resetsAt: now + 90 * MIN })] })], new Set(), now, nowhere);
    assert.equal(pausedStatus(views, now).text, '$(watch) Claude 1h 30m');
    assert.equal(pausedStatus(views, now + 2 * HOUR).text, '$(debug-continue) Claude: ready to continue');
    assert.equal(formatLeft(59 * MIN), '59m');
    assert.equal(formatLeft(50 * HOUR), '2d 2h');
});

const win = (o) => ({ label: '5-hour limit', percent: 50, resetsAt: now + 2 * HOUR, hasReset: false, reachedAt: null, runsOutAt: null, ...o });
const limits = (o) => ({ fiveHour: null, weekly: null, modelWeekly: [], ...o });

test('alerts at 75% and 90%, keyed by window, not for a reached limit', () => {
    const resetsAt = now + 2 * HOUR;
    assert.deepEqual(limitAlerts(limits({ fiveHour: win({ percent: 74 }) }), now), []);
    assert.deepEqual(limitAlerts(limits({ fiveHour: win({ percent: 76, resetsAt }) }), now).map((a) => a.key), [`5-hour limit:${limitWindowKey(resetsAt)}:75`]);
    const [a] = limitAlerts(limits({ weekly: win({ label: 'Weekly limit', percent: 91, resetsAt }) }), now);
    assert.equal(a.key, `Weekly limit:${limitWindowKey(resetsAt)}:90`);
    assert.match(a.message, /^Your Claude weekly limit is 91% used: almost at the limit\./);
    assert.deepEqual(limitAlerts(limits({ fiveHour: win({ percent: 100, reachedAt: now - MIN }) }), now), []);
    assert.deepEqual(limitAlerts(limits({ fiveHour: win({ percent: 95, hasReset: true }) }), now), []);
    assert.deepEqual(limitAlerts(null, now), []);
});

test('the run-out alert says which pace it uses', () => {
    const [current] = limitAlerts(limits({ fiveHour: win({ runsOutAt: now + 20 * MIN }) }), now);
    assert.match(current.message, /^At your current pace/);
    const [usual] = limitAlerts(limits({ weekly: win({ label: 'Weekly limit', runsOutAt: now + 20 * MIN, forecast: {} }) }), now);
    assert.match(usual.message, /^At your usual pace/);
});

test('an alert when the pace runs the limit out within 30 minutes', () => {
    const keys = (runsOutAt) => limitAlerts(limits({ fiveHour: win({ runsOutAt }) }), now).map((a) => a.key.split(':').pop());
    assert.deepEqual(keys(now + 20 * MIN), ['runout']);
    assert.deepEqual(keys(now + 40 * MIN), []);
    assert.deepEqual(keys(now - MIN), []);
});

test('alerts due at once make one notification, one summary per limit', () => {
    // Installing with both limits over 90% and the 5-hour one running out: three alerts, one notification.
    const fresh = limitAlerts(limits({ fiveHour: win({ percent: 92, runsOutAt: now + 20 * MIN }), weekly: win({ label: 'Weekly limit', percent: 91 }) }), now);
    assert.equal(fresh.length, 3);
    const text = alertNotice(fresh);
    assert.match(text, /^Your Claude 5-hour limit is 92% used: almost at the limit\. At your current pace it runs out at about .+, before it resets .+\. Your Claude weekly limit is 91% used: almost at the limit\. It resets .+\.$/);
    assert.equal(alertNotice(fresh.slice(1)), text, "the run-out alert alone still gives its limit's whole summary");
    assert.equal(alertNotice([]), null);
});

test('the reset reminder names one session, or lists several in one notification', () => {
    const p = (title) => ({ title, project: 'proj', limitLabel: '5-hour limit' });
    assert.equal(reminderText([p('Fix it')]), 'Your Claude 5-hour limit has reset, but "Fix it" (proj) hasn\'t continued yet.');
    assert.equal(reminderText([p('A'), p('B'), p('C')]), 'Your Claude usage limits have reset, but 3 sessions haven\'t continued yet: "A" (proj), "B" (proj) and "C" (proj).');
    assert.match(reminderText([p('A'), p('B'), p('C'), p('D'), p('E')]), /: "A" \(proj\), "B" \(proj\), "C" \(proj\) and 2 more\.$/);
});

test('reminders: due after the reset and delay, and none for a reset long past', () => {
    const delay = 2 * MIN;
    const here = reminderDueAt({ resetsAt: now, inThisWindow: true }, delay);
    assert.equal(here, now + delay);
    assert.equal(reminderDueAt({ resetsAt: now, inThisWindow: false }, delay), now + delay + 15_000, 'another folder: a little later');
    assert.equal(reminderDueAt({ resetsAt: null, inThisWindow: true }, delay), null);
    assert.equal(reminderDueNow(here, now), false, 'not yet');
    assert.equal(reminderDueNow(here, here + MIN), true);
    assert.equal(reminderDueNow(here, here + REMIND_LATE_MS + MIN), false, 'a stop from before Headroom was installed');
});

test('cache warning: the conversation whose cache expires next, within 10 minutes', () => {
    const c = (title, expiresAt) => ({ title, project: 'proj', expiresAt, context: 150_000 });
    assert.equal(cacheWarning([c('a', now + CACHE_WARN_MS + MIN), c('b', now - MIN)], now), null);
    const w = cacheWarning([c('a', now + 8 * MIN), c('b', now + 3 * MIN)], now);
    assert.equal(w.text, '$(history) Cache 3m');
    assert.match(w.tooltip, /^"b" \(proj\)/);
    assert.match(w.tooltip, /about 150K tokens/);
});

test('reply cost comes from the most recently used conversation', () => {
    assert.equal(latestReplyCost([]), null);
    const files = [session({ recent: [{ at: now - HOUR, cost: 100 }] }), session({ recent: [{ at: now - MIN, cost: 10 }, { at: now, cost: 30 }] })];
    assert.equal(latestReplyCost(files), 20);
});

test('the Usage tab covers 7 local days, today last', () => {
    const days = lastSevenDays(now);
    assert.equal(days.length, 7);
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    assert.equal(days[6], today.getTime());
    const v = usageView([], null, null, os.homedir(), now);
    assert.equal(v.snapshot, null);
    assert.equal(v.days.length, 7);
    assert.equal(v.spend.days.length, 7);
    assert.equal(v.lastReplyAt, 0);
});

test('biggest requests: merged across files, with the session and the share of the period', () => {
    const bucket = Math.floor((now - HOUR) / BUCKET_MS) * BUCKET_MS;
    const big = (at, tokens, feed, gapMs = null) => ({ at, tokens, feed, gapMs });
    const files = [
        session({ kind: 'session', sessionId: 's1', aiTitle: 'Fix the build', cwds: { 'c:/w/app': [3, 'C:/w/app'] }, tokens: { [bucket]: [0, 1000, 9000, 0, 10] }, pending: null,
            top: { a: [big(now - HOUR, [0, 100, 900, 0, 1], 'reload', 2 * HOUR)], b: [big(now - 9 * DAY, [0, 0, 5000, 0, 1], 'reload')] } }),
        session({ kind: 'subagent', sessionId: 's1', aiTitle: null, cwds: {}, tokens: {}, pending: null, top: { a: [big(now - 2 * HOUR, [0, 0, 500, 0, 1], 'agent')] } }),
    ];
    const rows = biggestRequests(files, tokenBuckets(files), now - DAY, now + 1, os.homedir());
    assert.deepEqual(rows.map((r) => [r.feed, r.used, r.subagent, r.title, r.project]), [
        ['reload', 1000, false, 'Fix the build', 'app'],
        ['agent', 500, true, 'Fix the build', 'app'],
    ], 'the request from 9 days ago is outside the period');
    assert.equal(rows[0].share, 0.1);
    assert.equal(rows[0].gapMs, 2 * HOUR);
});

test('old markers are pruned, recent ones kept', () => {
    const m = new OnceMarkers(path.join(dir, 'prune'));
    m.claim('old');
    m.claim('new');
    const old = path.join(dir, 'prune', 'old');
    fs.utimesSync(old, new Date(now - 40 * DAY), new Date(now - 40 * DAY));
    assert.equal(m.prune(30 * DAY, now), 1);
    assert.equal(m.has('old'), false);
    assert.equal(m.has('new'), true);
});

test("a marker folder that has gone is made again, so reminders and alerts don't stop for good", () => {
    const where = path.join(dir, 'gone-later');
    const m = new OnceMarkers(where);
    fs.rmSync(where, { recursive: true, force: true });
    assert.equal(m.claim('alert:x'), true, 'claimed after making the folder again');
    assert.equal(m.claim('alert:x'), false, 'and only once');
});

test('a once-only marker is claimed by the first caller only', () => {
    const a = new OnceMarkers(path.join(dir, 'reminded'));
    const b = new OnceMarkers(path.join(dir, 'reminded'));
    assert.equal(a.has('alert:5-hour limit:1:90'), false);
    assert.equal(a.claim('alert:5-hour limit:1:90'), true);
    assert.equal(b.claim('alert:5-hour limit:1:90'), false, 'another window gets false');
    assert.equal(b.has('alert:5-hour limit:1:90'), true);
});
