// The Usage tab's estimates, the limit-reached view, the stops in force, and the alert keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const { windowView, activeStops, limitWindowKey, weeklyForecast, ownedBy, ownerAt, HOUR, DAY, WEEK, chatList, CHAT_DAYS } = require('../out/usageMath');
const { BUCKET_MS, costOf } = require('../out/scanner');

const MIN = 60_000;

// Steady use from `from` to `to` (ms before now), one reply per 10-minute bucket.
function steadyBuckets(now, from, to) {
    const b = new Map();
    for (let t = now - from; t < now - to; t += BUCKET_MS) // The sixth figure is the API cost; costOf prices a bare count as Opus 5.5.
        b.set(Math.floor(t / BUCKET_MS) * BUCKET_MS, [1000, 2000, 5000, 100000, 1, costOf([1000, 2000, 5000, 100000, 1])]);
    return b;
}

test('figures only: estimates start from the reported percentage', () => {
    const now = Date.now();
    const b = steadyBuckets(now, 3 * HOUR, 0);
    const w = { label: '5-hour limit', percent: 60, precise: 60, resetsAt: now + 2 * HOUR };
    const v = windowView(w, 5 * HOUR, HOUR, now, b, 500);
    assert.equal(v.percent, 60);
    assert.equal(v.reachedAt, null);
    assert.ok(v.curve.length > 2, 'has a curve');
    assert.ok(Math.abs(v.curve.at(-1)[1] - 60) < 2, `the curve ends near 60% (got ${v.curve.at(-1)[1]})`);
    // 60% in 3 hours is 20% an hour: the other 40% lasts 2 hours, so it runs out about at the reset.
    assert.ok(v.projection, 'has a projection');
    assert.ok(v.repliesLeft > 0);
});

test('figures only: a fast pace runs out before the reset', () => {
    const now = Date.now();
    const b = steadyBuckets(now, 1 * HOUR, 0);
    const w = { label: '5-hour limit', percent: 50, precise: 50, resetsAt: now + 4 * HOUR };
    const v = windowView(w, 5 * HOUR, HOUR, now, b, 500);
    assert.ok(v.runsOutAt !== null && v.runsOutAt < v.end, 'runs out before the reset');
    assert.ok(Math.abs(v.runsOutAt - (now + HOUR)) < 15 * MIN, 'about an hour from now at 50% an hour');
    assert.equal(v.projection[1][1], 100);
});

test("no chart when none of the window's use is on this PC, and when the weekly forecast can start", () => {
    const now = Date.now();
    // An account used on another device: 54% used, no chats here.
    const week = { label: 'Weekly limit', percent: 54, precise: 54.1, resetsAt: now + 3 * DAY };
    const away = windowView(week, 7 * DAY, DAY, now, new Map(), null, null, true);
    assert.equal(away.noLocalUse, true);
    assert.equal(away.curve, null);
    assert.equal(away.forecastFrom, null, 'nothing to count from');
    // Chats here for the last 3 days only: a chart, but the forecast needs 2 weeks, so it starts 11 days from now.
    const b = steadyBuckets(now, 3 * DAY, 0);
    const recent = windowView(week, 7 * DAY, DAY, now, b, null, null, true);
    assert.equal(recent.noLocalUse, false);
    assert.ok(recent.curve);
    assert.equal(recent.forecast, null);
    const first = Math.min(...b.keys());
    assert.equal(recent.forecastFrom, first + 2 * WEEK);
    // The 5-hour limit never has a forecast, so no date either.
    assert.equal(windowView({ ...week, label: '5-hour limit', resetsAt: now + HOUR }, 5 * HOUR, HOUR, now, b, null).forecastFrom, null);
});

test("ownedBy: each account gets its own part of a shared chat; files without owners go to the folder's account", () => {
    const now = Date.now();
    const switchAt = now - HOUR;
    const t = [1, 1, 1, 1, 1, 1];
    const file = (o) => ({ kind: 'session', sessionId: 's', tokens: {}, recent: [], pending: null, limits: [], ...o });
    const shared = file({
        owners: [[1, 'main'], [switchAt, 'work']],
        tokens: { [now - 2 * HOUR]: t, [now - 10 * MIN]: t },
        recent: [{ id: 'a', at: now - 2 * HOUR, cost: 1 }, { id: 'b', at: now - 10 * MIN, cost: 1 }],
        limits: [{ id: 'l', owner: 'main', hitAt: now - 90 * MIN }],
    });
    const old = file({ sessionId: 'old', tokens: { [now - DAY]: t } }); // written before owners were recorded
    const sub = { ...file({ kind: 'subagent' }), tokens: { [now - 5 * MIN]: t } }; // goes by its session's owners
    const mine = ownedBy([shared, old, sub], 'work', 'main');
    assert.deepEqual(mine.map((f) => f.sessionId), ['s', 's'], "Work: its part of the shared chat and its subagent, not Main's old chat");
    assert.deepEqual(Object.keys(mine[0].tokens).map(Number), [now - 10 * MIN]);
    assert.deepEqual(mine[0].recent.map((r) => r.id), ['b']);
    assert.deepEqual(mine[0].limits, [], "Main's limit stop isn't Work's");
    const main = ownedBy([shared, old, sub], 'main', 'main');
    assert.deepEqual(main.map((f) => f.sessionId), ['s', 'old', 's']);
    assert.deepEqual(main[2].tokens, {}, "the subagent's replies came after the switch: none are Main's");
    assert.deepEqual(Object.keys(main[0].tokens).map(Number), [now - 2 * HOUR]);
    assert.equal(main[0].limits.length, 1);
    assert.deepEqual(ownedBy([shared], null, 'main'), [], 'no account, nothing');
    assert.equal(ownerAt(undefined, now, 'main'), 'main');
});

test('figures only: a reset that has passed shows 0%', () => {
    const now = Date.now();
    const w = { label: '5-hour limit', percent: 80, precise: 80, resetsAt: now - MIN };
    const v = windowView(w, 5 * HOUR, HOUR, now - HOUR, new Map(), null);
    assert.equal(v.hasReset, true);
    assert.equal(v.percent, 0);
});

test('a limit stop shows the window as reached, with the line stepping up at the stop', () => {
    const now = Date.now();
    const b = steadyBuckets(now, 3 * HOUR, 30 * MIN);
    const w = { label: '5-hour limit', percent: 72, precise: 71.4, resetsAt: now + 2 * HOUR };
    const hitAt = now - 30 * MIN;
    const v = windowView(w, 5 * HOUR, HOUR, now - 20 * MIN, b, 500, { hitAt, resetsAt: now + 2 * HOUR });
    assert.equal(v.percent, 100);
    assert.equal(v.reachedAt, hitAt);
    assert.equal(v.projection, null);
    assert.equal(v.runsOutAt, null);
    assert.equal(v.repliesLeft, null);
    assert.deepEqual(v.curve.at(-2), [hitAt, 100]);
    assert.equal(v.curve.at(-1)[1], 100, 'and stays at 100% until now');
    assert.ok(v.curve.slice(0, -2).every(([t]) => t < hitAt), 'the figures draw only the line before the stop');
});

test("a limit stop from a newer window than the figures draws no line from them", () => {
    const now = Date.now();
    const w = { label: '5-hour limit', percent: 90, precise: 90, resetsAt: now - HOUR };
    const v = windowView(w, 5 * HOUR, HOUR, now - 3 * HOUR, steadyBuckets(now, 3 * HOUR, 0), 500, { hitAt: now - 10 * MIN, resetsAt: now + 4 * HOUR });
    assert.equal(v.percent, 100);
    assert.equal(v.hasReset, false);
    assert.equal(v.curve, null);
    assert.equal(v.end, now + 4 * HOUR);
});

test('a limit stop whose reset has passed is ignored', () => {
    const now = Date.now();
    const w = { label: '5-hour limit', percent: 12, precise: 12, resetsAt: now + 4 * HOUR };
    const v = windowView(w, 5 * HOUR, HOUR, now, new Map(), null, { hitAt: now - 5 * HOUR, resetsAt: now - MIN });
    assert.equal(v.percent, 12);
    assert.equal(v.reachedAt, null);
});

const limit = (o) => ({ id: 'x', sessionId: 's', message: '', cwd: null, continuedAt: null, continuedVia: null, outcome: 'waiting', ...o });

test('activeStops takes the latest waiting stop of each kind', () => {
    const now = Date.now();
    const files = [
        { limits: [limit({ hitAt: now - 3 * HOUR, resetsAt: now + HOUR, limitType: 'five_hour' })] },
        {
            limits: [
                limit({ hitAt: now - HOUR, resetsAt: now + HOUR, limitType: 'five_hour' }),
                limit({ hitAt: now - 2 * HOUR, resetsAt: now + 2 * DAY, limitType: 'seven_day_overage_included' }),
            ],
        },
    ];
    const s = activeStops(files, now);
    assert.deepEqual(s.fiveHour, { hitAt: now - HOUR, resetsAt: now + HOUR });
    assert.deepEqual(s.weekly, { hitAt: now - 2 * HOUR, resetsAt: now + 2 * DAY });
});

test('activeStops ignores a stop that reset, or whose session went on before the reset', () => {
    const now = Date.now();
    assert.equal(activeStops([{ limits: [limit({ hitAt: now - 6 * HOUR, resetsAt: now - HOUR, limitType: 'five_hour' })] }], now).fiveHour, null);
    // Went on before the reset: on usage credits, so the limit isn't stopping it.
    assert.equal(activeStops([{ limits: [limit({ hitAt: now - HOUR, resetsAt: now + HOUR, limitType: 'five_hour', outcome: 'you' })] }], now).fiveHour, null);
});

test('limitWindowKey gives one key for the jittered reset times /usage returns', () => {
    // Seen on 2026-12-07: the same reset came back between …999650 and …000441.
    const keys = new Set([1796600999650, 1796600999809, 1796600999912, 1796601000101, 1796601000280, 1796601000441].map(limitWindowKey));
    assert.equal(keys.size, 1);
    assert.notEqual(limitWindowKey(1796601000000), limitWindowKey(1796601000000 + 5 * HOUR), 'the next window gets a new key');
});

// Past weeks with a known cost in the stretch that matches "now to the reset", k weeks earlier. The cost is given
// directly, so with 1,000 per 1% a cost of 20,000 is 20%.
function pastWeeks(now, costs) {
    const b = new Map();
    costs.forEach((c, i) => {
        const k = i + 1;
        const key = Math.floor((now - k * WEEK + HOUR) / BUCKET_MS) * BUCKET_MS;
        b.set(key, [c, 0, 0, 0, 1, c]);
    });
    return b;
}

test('forecast: the quietest, typical and busiest of the past weeks, from where the week is now', () => {
    const now = Date.now();
    const f = weeklyForecast(pastWeeks(now, [20000, 40000, 30000, 10000]), now, now + 2 * DAY, 30, 1000, now - 5 * WEEK);
    assert.equal(f.weeks, 4);
    assert.equal(f.low.at(-1)[1], 40);
    assert.equal(f.mid.at(-1)[1], 55, 'the median of 40, 50, 60 and 70');
    assert.equal(f.high.at(-1)[1], 70);
    assert.deepEqual(f.mid[0], [now, 30], 'starts from now');
    assert.equal(f.mid.at(-1)[0], now + 2 * DAY, 'ends at the reset');
    assert.equal(f.midRunsOutAt, null);
    assert.equal(f.usualDays.length, 7);
});

test("forecast: a usual day is each weekday's median, so one heavy week doesn't lift it", () => {
    const now = Date.now();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    // The last four Mondays at noon: 1%, 1%, 1% and 50% (1,000 per 1%). Their mean would be 13.25%.
    const b = pastWeeks(now, [1000, 1000]);
    const costs = [1000, 1000, 1000, 50000];
    for (let i = 1, n = 0; i <= 28 && n < 4; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        if (d.getDay() !== 1) continue;
        d.setHours(12);
        b.set(Math.floor(d.getTime() / BUCKET_MS) * BUCKET_MS, [costs[n], 0, 0, 0, 1, costs[n]]);
        n++;
    }
    const f = weeklyForecast(b, now, now + 2 * DAY, 30, 1000, now - 5 * WEEK);
    assert.equal(f.weeks, 4);
    assert.ok(Math.abs(f.usualDays[0] - 1) < 1e-9, `Monday ${f.usualDays[0]}`);
});

test('forecast: when the typical week runs out, and the busiest', () => {
    const now = Date.now();
    // The files go back 3.5 weeks: a fourth week isn't on disk, so it doesn't count as a week with no use.
    const f = weeklyForecast(pastWeeks(now, [5000, 15000, 30000]), now, now + 2 * DAY, 90, 1000, now - 3.5 * WEEK);
    assert.equal(f.weeks, 3);
    assert.equal(f.mid.at(-1)[1], 105);
    assert.ok(f.midRunsOutAt > now && f.midRunsOutAt < now + 2 * DAY);
    assert.ok(f.highRunsOutAt !== null && f.highRunsOutAt <= f.midRunsOutAt);
});

test('forecast: needs 2 past weeks on disk', () => {
    const now = Date.now();
    assert.equal(weeklyForecast(pastWeeks(now, [20000, 40000]), now, now + 2 * DAY, 30, 1000, now - 1.5 * WEEK), null);
});

test("the weekly window uses the forecast instead of the last day's pace when asked", () => {
    const now = Date.now();
    const b = steadyBuckets(now, 5 * WEEK, 0);
    const w = { label: 'Weekly limit', percent: 40, precise: 40, resetsAt: now + 3 * DAY };
    const plain = windowView(w, 7 * DAY, DAY, now, b, 500);
    assert.equal(plain.forecast, null);
    assert.ok(plain.projection);
    const v = windowView(w, 7 * DAY, DAY, now, b, 500, null, true);
    assert.ok(v.forecast, 'has a forecast');
    assert.equal(v.projection, null);
    assert.equal(v.runsOutAt, v.forecast.midRunsOutAt);
    // Steady use: every past week matches, so the band has no width.
    assert.ok(Math.abs(v.forecast.high.at(-1)[1] - v.forecast.low.at(-1)[1]) < 1);
});

test('spendByKind: each MCP server and skill with its tokens and cost, in its group', () => {
    const { spendByKind } = require('../out/usageMath');
    const { KIND_BUCKET_MS } = require('../out/scanner');
    const block = 10 * KIND_BUCKET_MS;
    // [input, output, cache writes, cache reads, replies, cost]
    const file = {
        kind: 'session', sessionId: 's', pending: null,
        kinds: {
            [block]: {
                'mcp:github': [100, 50, 0, 1000, 1, 0.5],
                'mcp:claude_ai_Linear': [10, 5, 0, 0, 1, 0.1],
                'skill:pdf': [20, 0, 0, 0, 0, 0.2],
                shell: [300, 0, 0, 0, 0, 1],
            },
            [block + KIND_BUCKET_MS]: { 'mcp:github': [50, 0, 0, 0, 0, 0.25] },
        },
    };
    const kinds = spendByKind([file], block, block + 2 * KIND_BUCKET_MS);
    const mcp = kinds.find((k) => k.key === 'mcp');
    assert.equal(mcp.used, 215);
    assert.ok(Math.abs(mcp.cost - 0.85) < 1e-9);
    assert.equal(mcp.cacheReads, 1000);
    assert.deepEqual(mcp.items.map((i) => [i.name, i.used]), [['github', 200], ['claude_ai_Linear', 15]], 'largest first, both blocks added');
    assert.ok(Math.abs(mcp.items[0].cost - 0.75) < 1e-9);
    assert.deepEqual(kinds.find((k) => k.key === 'skills').items, [{ name: 'pdf', used: 20, cost: 0.2 }]);
    assert.deepEqual(kinds.find((k) => k.key === 'shell').items, [], 'a kind without items');
    assert.deepEqual(spendByKind([file], block + KIND_BUCKET_MS, block + 2 * KIND_BUCKET_MS).find((k) => k.key === 'mcp').items.map((i) => i.name), ['github'], 'only the period');
});

test('chatList: the last 30 days, every chat once, most recent first, a live link on one chat only', () => {
    const NOW = 100 * DAY;
    const chat = (o) => ({ kind: 'session', sessionId: 's', file: 'x', lastAt: 0, mtimeMs: 0, aiTitle: null, customTitle: null, lastPrompt: null, lastModel: null, cwds: {}, ...o });
    const files = [
        chat({ sessionId: 'old', lastAt: NOW - 2 * DAY, aiTitle: 'Old chat', remote: 'cse_dead' }),
        chat({ sessionId: 'new', lastAt: NOW - HOUR, customTitle: 'New chat', remote: 'cse_live', cwds: { 'c:/p/app': [3, 'C:/p/App'] } }),
        chat({ sessionId: 'new', lastAt: NOW - HOUR, account: 'Work' }), // the same chat through another account's scanner
        chat({ sessionId: 'empty', mtimeMs: NOW - DAY }), // no reply yet: its file's time
        chat({ sessionId: 'resumed', lastAt: NOW - 3 * DAY, remote: 'cse_live' }), // an older chat naming the same link
        chat({ sessionId: 'ancient', lastAt: NOW - (CHAT_DAYS + 1) * DAY, remote: 'cse_live' }),
        { ...chat({ sessionId: 'new', lastAt: NOW }), kind: 'subagent' },
    ];
    const rows = chatList(files, 'C:/home', new Set(['cse_live']), NOW);
    assert.deepEqual(rows.map((r) => r.id), ['new', 'empty', 'old', 'resumed'], 'not the one from 31 days ago');
    assert.equal(rows[0].title, 'New chat');
    assert.equal(rows[0].project, 'App');
    assert.deepEqual(rows.map((r) => r.remote), [true, false, false, false], "a dead link is off, and a live one is the newest chat's");
    assert.equal(rows[1].title, 'Untitled session');
    assert.deepEqual(chatList(files, 'C:/home', null, NOW).map((r) => r.remote), [null, null, null, null], "links that can't be read: unknown");
});
