// The Usage tab's estimates, the limit-reached view, the stops in force, and the alert keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const { windowView, activeStops, limitWindowKey, HOUR, DAY } = require('../out/usageMath');
const { BUCKET_MS } = require('../out/scanner');

const MIN = 60_000;

// Steady use from `from` to `to` (ms before now), one reply per 10-minute bucket.
function steadyBuckets(now, from, to) {
    const b = new Map();
    for (let t = now - from; t < now - to; t += BUCKET_MS) b.set(Math.floor(t / BUCKET_MS) * BUCKET_MS, [1000, 2000, 5000, 100000, 1]);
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
