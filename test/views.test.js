// What the extension shows: the Limits tab's lists, the status bar text, the limit alerts, and the once-only markers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { runningChats, switchBlockedText, RUNNING_QUIET_MS, autoContinued, continuedDueAt, continuedText, pausedLimits, limitHistory, findLimit, pausedStatus, formatLeft, limitLabel, reminderText, reminderDueAt, reminderDueNow, REMIND_LATE_MS, PAUSED_WINDOW_MS } = require('../out/limitList');
const { limitAlerts, alertNotice, cacheWarning, latestReplyCost, lastSevenDays, usageView, biggestRequests, tokenBuckets, CACHE_WARN_MS, usageSections, collapsedSections, USAGE_SECTIONS, DEFAULT_USAGE_SECTIONS } = require('../out/usageView');
const { BUCKET_MS } = require('../out/scanner');
const { OnceMarkers } = require('../out/onceMarkers');
const { HOUR, DAY, limitWindowKey, liftedAt, activeStops, LIFT_BELOW_PERCENT, rememberLifts, windowView, windowLifts } = require('../out/usageMath');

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

test('the "almost at the limit" alert fires at the percentage you set', () => {
    const keys = (percent, highAt) => limitAlerts(limits({ fiveHour: win({ percent }) }), now, highAt).map((a) => a.key.split(':').pop());
    assert.deepEqual(keys(92, 90), ['90'], 'the default');
    assert.deepEqual(keys(92, 95), ['75'], 'at 95%, 92% is only getting close');
    assert.deepEqual(keys(96, 95), ['95']);
    assert.match(limitAlerts(limits({ fiveHour: win({ percent: 96 }) }), now, 95)[0].message, /almost at the limit/);
    assert.deepEqual(keys(72, 70), ['70'], 'at 70%, the 75% alert has nothing left to add');
    assert.deepEqual(keys(80, 70), ['70']);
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

test('continued notice: sessions that went on by themselves after a recent reset, oldest first', () => {
    const reset = now - 10 * MIN;
    const went = (id, o) => limit({ id, hitAt: reset - HOUR, resetsAt: reset, outcome: 'automatic', continuedVia: 'task-notification', continuedAt: reset + 90_000, ...o });
    const files = [
        session({ limits: [went('hook', { continuedAt: reset + 2 * MIN })] }),
        session({ limits: [went('terminal', { continuedAt: reset + 30_000 })] }),
        session({ limits: [went('you', { outcome: 'you' })] }),
        session({ limits: [limit({ id: 'waiting' })] }),
        session({ limits: [went('early', { continuedAt: reset - 20 * MIN })] }),
        session({ limits: [went('long ago', { resetsAt: now - 3 * HOUR, continuedAt: now - 3 * HOUR + MIN })], mtimeMs: now - 2 * HOUR }),
        session({ limits: [went('no reset', { resetsAt: null })] }),
    ];
    const list = autoContinued(files, now, nowhere);
    assert.deepEqual(list.map((p) => p.id), ['terminal', 'hook'], 'not typed by you, still waiting, before the reset, long past or without a reset');
    assert.equal(continuedDueAt({ continuedAt: now, inThisWindow: true }), now);
    assert.equal(continuedDueAt({ continuedAt: now, inThisWindow: false }), now + 15_000, 'another folder: a little later');
    const p = (title) => ({ title, project: 'proj', limitLabel: '5-hour limit' });
    assert.equal(continuedText([p('Fix it')]), 'Your Claude 5-hour limit has reset, and "Fix it" (proj) continued by itself.');
    assert.equal(continuedText([p('A'), p('B')]), 'Your Claude usage limits have reset, and 2 sessions continued by themselves: "A" (proj) and "B" (proj).');
    // A session on an account the panel doesn't use now says which.
    assert.equal(continuedText([{ ...p('Fix it'), account: 'Main' }]), 'Your Claude 5-hour limit has reset, and "Fix it" (proj, on Main) continued by itself.');
    assert.equal(reminderText([{ ...p('Fix it'), account: 'Main' }]), 'Your Claude 5-hour limit has reset, but "Fix it" (proj, on Main) hasn\'t continued yet.');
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

test("several accounts: activity from every account's files, limits only from the active account's", () => {
    const bucket = Math.floor((now - HOUR) / BUCKET_MS) * BUCKET_MS;
    const mine = session({ kind: 'session', sessionId: 'mine', aiTitle: 'Mine', cwds: {}, kinds: {}, models: {}, pending: null, tokens: { [bucket]: [0, 100, 900, 0, 1, 1] }, top: {}, mainAt: now - HOUR, recent: [] });
    const theirs = session({ kind: 'session', sessionId: 'theirs', aiTitle: 'Theirs', account: 'Work', cwds: {}, kinds: {}, models: {}, pending: null, tokens: { [bucket]: [0, 300, 2700, 0, 3, 3] }, top: {}, mainAt: now - HOUR, recent: [], limits: [limit({ id: 'w', hitAt: now - 30 * MIN, resetsAt: now + HOUR })] });
    const snap = { fetchedAt: now - MIN, plan: 'Pro', fiveHour: { label: '5-hour limit', percent: 10, precise: 10, resetsAt: now + 2 * HOUR }, weekly: null, modelWeekly: [], weeklyBreakdown: null, credits: null };
    const v = usageView([mine, theirs], snap, null, os.homedir(), now, 0, [mine], ['Pro']);
    const today = v.days[6].tokens;
    assert.equal(today[1] + today[2], 4000, "tokens per day: both accounts' requests");
    assert.deepEqual(v.contexts.map((c) => [c.title, c.account]).sort(), [['Mine', null], ['Theirs', 'Work']]);
    assert.equal(v.snapshot.fiveHour.reachedAt, null, "another account's limit stop doesn't make this one reached");
    assert.equal(v.models.plan.count, 2);
    // Figures from before the stop: 10% then says nothing about it (figures after it at 10% would mean an early reset).
    const before = { ...snap, fetchedAt: now - 40 * MIN };
    assert.equal(usageView([mine, theirs], before, null, os.homedir(), now, 0, [theirs]).snapshot.fiveHour.reachedAt !== null, true, 'with that account active, it does');
});

test('running chats: mid-turn and written to lately; the switch waits for them', () => {
    const files = [
        session({ kind: 'session', sessionId: 'busy', aiTitle: 'Port the API', cwd: 'C:/w/app', turnOpen: true, mtimeMs: now - MIN }),
        session({ kind: 'session', sessionId: 'idle', aiTitle: 'Done', cwd: 'C:/w/app', turnOpen: false, mtimeMs: now - MIN }),
        session({ kind: 'session', sessionId: 'crashed', aiTitle: 'Left mid-turn', cwd: 'C:/w/app', turnOpen: true, mtimeMs: now - RUNNING_QUIET_MS - MIN }),
        session({ kind: 'subagent', sessionId: 'busy', turnOpen: true, mtimeMs: now }),
    ];
    assert.deepEqual(runningChats(files, now), [{ sessionId: 'busy', title: 'Port the API', project: 'app', account: null }]);
    // Another account's busy chat counts too, and says which account it's on.
    const elsewhere = [{ ...files[0], account: 'Main' }];
    assert.equal(switchBlockedText(runningChats(elsewhere, now)), 'Claude is still working in "Port the API" (app, on Main). Switch accounts once it has finished.');
    assert.equal(switchBlockedText(runningChats(files, now)), 'Claude is still working in "Port the API" (app). Switch accounts once it has finished.');
    assert.equal(
        switchBlockedText([{ title: 'A', project: 'p' }, { title: 'B', project: 'q' }]),
        'Claude is still working in 2 chats: "A" (p), "B" (q). Switch accounts once they have finished.',
    );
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

test('usageSections: the setting gives the shown sections in order, each known one once', () => {
    assert.deepEqual(usageSections(undefined), DEFAULT_USAGE_SECTIONS, 'not set: the default');
    assert.deepEqual(usageSections('tokens'), DEFAULT_USAGE_SECTIONS, 'not a list: the default');
    assert.deepEqual(usageSections([]), [], 'an empty list hides them all');
    assert.deepEqual(usageSections(['biggest', 'limits', 'biggest', 'nope', 3]), ['biggest', 'limits'], 'order kept, repeats and unknown keys dropped');
    assert.ok(DEFAULT_USAGE_SECTIONS.every((k) => USAGE_SECTIONS.includes(k)));
});

test('collapsedSections: known keys once; anything but a list is none collapsed', () => {
    assert.deepEqual(collapsedSections(undefined), [], 'nothing stored yet');
    assert.deepEqual(collapsedSections('tokens'), [], 'not a list');
    assert.deepEqual(collapsedSections(['models', 'tokens', 'models', 'nope']), ['models', 'tokens']);
});

test('the panel and package.json list the same Usage sections as usageView.ts', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const js = fs.readFileSync(path.join(root, 'media', 'dashboard.js'), 'utf8');
    const list = (name) => JSON.parse(js.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`))[1].replace(/'/g, '"'));
    assert.deepEqual(list('USAGE_SECTIONS'), [...USAGE_SECTIONS]);
    assert.deepEqual(list('DEFAULT_SECTIONS'), [...DEFAULT_USAGE_SECTIONS]);
    const setting = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).contributes.configuration.properties['headroom.usageSections'];
    assert.deepEqual(setting.items.enum, [...USAGE_SECTIONS]);
    assert.deepEqual(setting.default, [...DEFAULT_USAGE_SECTIONS]);
});

// An early reset (a free reset), as recorded on 2026-12-10 (IST): the weekly limit stopped a chat at 19:25:14; the
// figures fetched at 19:25:16 said 100%; at 19:30:24, 0.7%, with the same reset time (12 Dec 23:30).
const T = (hms) => Date.parse(`2026-12-10T${hms}+05:30`);
const WEEKLY_RESET = Date.parse('2026-12-12T23:30:00+05:30');
const snapAt = (fetchedAt, fivePct, weeklyPct) => ({
    fetchedAt,
    plan: 'Pro',
    fiveHour: { label: '5-hour limit', percent: Math.ceil(fivePct), precise: fivePct, resetsAt: T('23:59:00') },
    weekly: { label: 'Weekly limit', percent: Math.ceil(weeklyPct), precise: weeklyPct, resetsAt: WEEKLY_RESET },
    modelWeekly: [],
    weeklyBreakdown: [],
    credits: { enabled: false, offReason: 'Off', currency: 'USD', used: null, limit: null, percent: null },
});
const weeklyStop = { id: 'w1', sessionId: 'rs', message: '', cwd: 'C:/proj', continuedAt: null, continuedVia: null, outcome: 'waiting', limitType: 'seven_day', hitAt: T('19:25:14'), resetsAt: WEEKLY_RESET };

test('liftedAt: an early reset shows as figures fetched after the stop, well under 100%, before the reset', () => {
    assert.equal(liftedAt(weeklyStop, snapAt(T('19:25:16'), 7.9, 100)), null, 'still at the limit');
    assert.equal(liftedAt(weeklyStop, snapAt(T('19:30:24'), 6.4, 0.7)), T('19:30:24'), 'the free reset');
    assert.equal(liftedAt(weeklyStop, snapAt(T('19:20:00'), 6.4, 0.7)), null, 'figures from before the stop can lag it');
    assert.equal(liftedAt(weeklyStop, snapAt(T('19:30:24'), 6.4, 99.6)), null, '99.6% is the limit, not a reset');
    assert.equal(liftedAt(weeklyStop, snapAt(T('19:30:24'), 6.4, LIFT_BELOW_PERCENT)), null, 'the line itself is not under it');
    assert.equal(liftedAt(weeklyStop, snapAt(WEEKLY_RESET + 1000, 6.4, 0.7)), null, 'after the reset it reset as planned');
    assert.equal(liftedAt(weeklyStop, null), null, 'no figures');
    const fiveStop = { ...weeklyStop, limitType: 'five_hour', resetsAt: T('23:59:00') };
    assert.equal(liftedAt(fiveStop, snapAt(T('19:30:24'), 6.4, 100)), T('19:30:24'), 'a 5-hour stop goes by the 5-hour figure');
    assert.equal(liftedAt({ ...weeklyStop, limitType: 'seven_day_overage_included' }, snapAt(T('19:30:24'), 6.4, 0.7)), T('19:30:24'));
    assert.equal(liftedAt({ ...weeklyStop, limitType: 'seven_day_opus' }, snapAt(T('19:30:24'), 6.4, 0.7)), null, 'a per-model limit has no such figure here');
});

test('an early reset: the bar shows the real figure, and the Limits tab, status bar and reminder treat it as reset', () => {
    const now = T('19:31:00');
    const files = [session({ sessionId: 'rs', limits: [weeklyStop] })];
    const lifted = (l) => liftedAt(l, snapAt(T('19:30:24'), 6.4, 0.7));
    assert.ok(activeStops(files, now).weekly, 'without the rule the stop is in force');
    assert.equal(activeStops(files, now, lifted).weekly, null, 'lifted: no longer in force');
    const [p] = pausedLimits(files, new Set(), now, nowhere, lifted);
    assert.equal(p.liftedAt, T('19:30:24'));
    assert.equal(p.resetsAt, T('19:30:24'), 'it can go on from the lift');
    assert.equal(p.plannedResetAt, WEEKLY_RESET);
    assert.equal(pausedStatus([p], now).text, '$(debug-continue) Claude: ready to continue');
    assert.match(pausedStatus([p], now).tooltip, /been reset early/);
    assert.ok(reminderDueNow(reminderDueAt(p, 2 * MIN), T('19:33:00')), 'the reminder comes now, not in two days');
    assert.match(reminderText([p]), /^Your Claude weekly limit has been reset early, but "Fix the build"/);
    assert.equal(findLimit(files, 'w1', nowhere, lifted).liftedAt, T('19:30:24'), 'Continue finds it the same way');
    // A stop that has gone on isn't judged on today's figures; one seen lifted while it waited stays so in the history.
    const done = [session({ sessionId: 'rs', limits: [{ ...weeklyStop, outcome: 'you', continuedAt: T('19:32:00') }] })];
    const after = (l) => liftedAt(l, snapAt(T('19:33:00'), 6.4, 0.7)); // fetched after it went on
    assert.equal(findLimit(done, 'w1', nowhere, rememberLifts(new Map(), after)).liftedAt, null, 'only figures from after it went on');
    assert.equal(findLimit(done, 'w1', nowhere, lifted).liftedAt, T('19:30:24'), 'figures from while it waited count');
    const known = new Map();
    pausedLimits(files, new Set(), now, nowhere, rememberLifts(known, lifted));
    const [row] = limitHistory(done, 0, nowhere, rememberLifts(known, () => null));
    assert.equal(row.liftedAt, T('19:30:24'), 'seen while it waited: the history says it was reset early');
    // The hook continued it after the lift: the "continued" notice says so.
    const auto = [session({ sessionId: 'rs', mtimeMs: T('19:32:00'), limits: [{ ...weeklyStop, outcome: 'automatic', continuedAt: T('19:31:30'), continuedVia: 'task-notification' }] })];
    const continued = autoContinued(auto, T('19:33:00'), nowhere, lifted);
    assert.equal(continued.length, 1, 'it went on after the lift, days before the reset');
    assert.match(continuedText(continued), /has been reset early, and "Fix the build" \(proj\) continued by itself/);
    assert.equal(autoContinued(auto, T('19:33:00'), nowhere).length, 0, 'without the rule it looked like it went on before its reset');
    // Figures fetched only after it went on don't make it a reset-early continue: it may have gone on with extra usage.
    const lateFigures = (l) => liftedAt(l, snapAt(T('19:32:40'), 6.4, 0.7));
    assert.equal(autoContinued(auto, T('19:33:00'), nowhere, lateFigures).length, 0);
});

test('rememberLifts: the first sighting stands, whatever later figures say', () => {
    const known = new Map();
    let figures = snapAt(T('19:25:16'), 7.9, 100);
    const lifted = rememberLifts(known, (l) => liftedAt(l, figures));
    const f = session({ limits: [weeklyStop] });
    assert.equal(lifted(weeklyStop, f), null, 'at the limit: nothing to remember');
    figures = snapAt(T('19:30:24'), 6.4, 0.7);
    assert.equal(lifted(weeklyStop, f), T('19:30:24'));
    figures = snapAt(T('19:36:23'), 12.3, 1.7);
    assert.equal(lifted(weeklyStop, f), T('19:30:24'), "a later fetch doesn't move the reset on");
    figures = snapAt(T('23:00:00'), 50, 93);
    assert.equal(lifted(weeklyStop, f), T('19:30:24'), "use climbing back over 90% doesn't put the stop back in force");
    assert.equal(activeStops([f], T('23:01:00'), lifted).weekly, null);
    assert.deepEqual([...known], [['w1', T('19:30:24')]]);
});

test('after an early reset the estimates count from the reset, and the alerts start afresh', () => {
    const now = Date.now();
    const weekReset = now + 2 * DAY;
    // Heavy use before the reset (the week that ran out), a little after it.
    const buckets = new Map();
    const put = (at, cost) => buckets.set(Math.floor(at / BUCKET_MS) * BUCKET_MS, [0, 1000, 0, 0, 1, cost]);
    for (let h = 100; h > 30; h--) put(now - h * HOUR, 10);
    const lift = now - 20 * HOUR;
    for (let h = 19; h > 0; h--) put(now - h * HOUR, 0.5);
    const w = { label: 'Weekly limit', percent: 10, precise: 10, resetsAt: weekReset };
    const whole = windowView(w, 7 * DAY, DAY, now - 1000, buckets, null);
    const fromLift = windowView(w, 7 * DAY, DAY, now - 1000, buckets, null, null, false, lift);
    assert.equal(fromLift.liftedFrom, lift);
    assert.equal(fromLift.start, lift, 'the chart starts at the reset');
    assert.equal(fromLift.tokens[1], 19_000, "only the 19 hours since the reset: the old week's use isn't counted");
    assert.equal(whole.tokens[1], 89_000);
    assert.equal(whole.liftedFrom, null);
    const key = (v) => limitAlerts({ fiveHour: null, weekly: { ...v, percent: 92, precise: 92 }, modelWeekly: [] }, now, 90)[0].key;
    assert.notEqual(key(fromLift), key(whole), 'an alert claimed before the reset is a new one after it');
    // windowLifts counts from the stop that was reset early: its lift may have been seen hours late, and nothing was
    // used between the stop and the reset.
    const files = [session({ limits: [{ ...weeklyStop, hitAt: now - 21 * HOUR, resetsAt: weekReset }] })];
    assert.deepEqual(windowLifts(files, now, () => lift), { fiveHour: null, weekly: now - 21 * HOUR });
});

test("the limit history doesn't merge a stop after an early reset into the one before it", () => {
    const first = { ...weeklyStop, id: 'h1', outcome: 'you', continuedAt: T('19:31:00') };
    const second = { ...weeklyStop, id: 'h2', hitAt: T('22:00:00'), outcome: 'waiting' };
    const files = [session({ sessionId: 'rs', mtimeMs: T('22:00:00'), limits: [first, second] })];
    const lifted = (l) => (l.id === 'h1' ? T('19:30:24') : null);
    assert.equal(limitHistory(files, T('00:00:00'), nowhere).length, 1, 'without the rule: one entry, "reached 2 times"');
    assert.equal(limitHistory(files, T('00:00:00'), nowhere, lifted).length, 2, 'two stops, with a reset between');
});

test("a later stop that wasn't reset early doesn't undo the earlier reset's start", () => {
    const now = Date.now();
    const reset = now + 2 * DAY;
    const a = { ...weeklyStop, id: 'a', hitAt: now - 30 * HOUR, resetsAt: reset, outcome: 'you' };
    const b = { ...weeklyStop, id: 'b', hitAt: now - 5 * HOUR, resetsAt: reset, outcome: 'you' }; // used up again, then extra usage
    const files = [session({ limits: [a, b] })];
    const lifted = (l) => (l.id === 'a' ? now - 28 * HOUR : null);
    assert.equal(windowLifts(files, now, lifted).weekly, now - 30 * HOUR, "from stop a, which was reset early");
});

test('the status bar says when a session can continue already, beside another one\'s countdown', () => {
    const now = Date.now();
    const ready = { title: 'A', project: 'p', limitLabel: 'Weekly limit', resetsAt: now - MIN, liftedAt: now - MIN };
    const waiting = { title: 'B', project: 'p', limitLabel: '5-hour limit', resetsAt: now + 2 * HOUR, liftedAt: null };
    const s = pausedStatus([waiting, ready], now);
    assert.match(s.text, /Claude 2h/);
    assert.match(s.tooltip, /1 session can continue now/);
    assert.doesNotMatch(pausedStatus([waiting], now).tooltip, /can continue now/);
});

test('a history row of a stop reset early says so', () => {
    const files = [session({ sessionId: 'rs', mtimeMs: T('19:31:00'), limits: [weeklyStop] })];
    const [row] = limitHistory(files, T('00:00:00'), nowhere, (l) => liftedAt(l, snapAt(T('19:30:24'), 6.4, 0.7)));
    assert.equal(row.liftedAt, T('19:30:24'));
    assert.equal(row.plannedResetAt, WEEKLY_RESET);
});
