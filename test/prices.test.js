// API list prices, each reply's cost, use per model, and the plan comparison in "Models and API cost".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { priceOf, dollars, modelName, contextWindowOf, PLAN_PRICES } = require('../out/prices');
const { costOf } = require('../out/scanner');
const { spendByModel, cacheStates, DAY, HOUR } = require('../out/usageMath');
const { modelsView } = require('../out/usageView');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('prices: by model id, with or without a date, and none for an unknown model', () => {
    assert.deepEqual(priceOf('claude-opus-5-5'), { input: 4, output: 20, write5m: 5, write1h: 8, read: 0.2 });
    assert.deepEqual(priceOf('claude-haiku-4-5-20251001'), priceOf('claude-haiku-4-5'));
    assert.equal(priceOf('claude-opus-5-6'), null, "a newer model isn't priced as an older one");
    assert.equal(priceOf(null), null);
    // Fable 5.2's cache reads are 0.025x input.
    assert.equal(priceOf('claude-fable-5-2').read, 0.2);
});

test("prices: Haiku 5.5 costs 5x for a prompt over 100K tokens", () => {
    assert.equal(priceOf('claude-haiku-5-5', 100_000).input, 0.1);
    assert.equal(priceOf('claude-haiku-5-5', 100_001).input, 0.5);
    assert.equal(priceOf('claude-opus-5-5', 900_000).input, 4, 'other models have no long-prompt price');
});

test('a request in dollars, and the cost figure the estimates use', () => {
    // 100 input, 50 output, 1,000 written to the 1-hour cache, 20,000 read, on Opus 5.5.
    close(dollars(priceOf('claude-opus-5-5'), 100, 50, 0, 1000, 20000), (400 + 1000 + 8000 + 4000) / 1e6);
    assert.equal(costOf([1, 2, 3, 4, 1, 0.5]), 0.5, 'a count with its cost');
    close(costOf([100, 50, 1000, 20000, 1]), (400 + 1000 + 8000 + 4000) / 1e6);
});

test('context windows: 1M, 200K on Haiku 4.5, unknown for a model not in the table', () => {
    assert.equal(contextWindowOf('claude-opus-5-5'), 1_000_000);
    assert.equal(contextWindowOf('claude-haiku-4-5-20251001'), 200_000);
    assert.equal(contextWindowOf('claude-opus-5-6'), null);
    assert.equal(contextWindowOf(null), null);
});

test("a conversation's context, its model and its window, for the last 7 days", () => {
    const s = (id, mainAt, lastModel, context) => ({ kind: 'session', sessionId: id, mainAt, lastModel, context, cacheTtlMs: HOUR, aiTitle: id, cwds: {} });
    const files = [s('new', now - HOUR, 'claude-opus-5-5', 481000), s('old', now - 8 * DAY, 'claude-opus-5-5', 9000), s('h', now - 2 * DAY, 'claude-haiku-4-5', 150000)];
    const rows = cacheStates(files, now, 7 * DAY, os.homedir());
    assert.deepEqual(rows.map((r) => [r.id, r.model, r.window, r.context]).sort(), [
        ['h', 'Haiku 4.5', 200_000, 150000],
        ['new', 'Opus 5.5', 1_000_000, 481000],
    ]);
});

test('model names', () => {
    assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
    assert.equal(modelName('claude-sonnet-5'), 'Sonnet 5');
    assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
    assert.equal(modelName('some-other-model'), 'some-other-model');
});

const now = Date.now();
const block = Math.floor((now - HOUR) / (15 * 60_000)) * 15 * 60_000;
const file = (kind, models) => ({ kind, sessionId: 's', pending: null, models: { [block]: models } });

test('use per model: summed across files, subagents counted, costliest first, unknown models last', () => {
    const files = [
        file('session', { 'claude-opus-5-5': [10, 20, 0, 300, 4000, 3, 1.5], 'claude-new-model': [1, 1, 0, 0, 0, 1, 0.01] }),
        file('subagent', { 'claude-haiku-5-5-20261001': [5, 5, 100, 0, 50, 2, 0.002], 'claude-opus-5-5': [0, 10, 0, 0, 0, 1, 0.5] }),
    ];
    const rows = spendByModel(files, now - DAY, now + 1);
    assert.deepEqual(rows.map((r) => [r.name, r.requests, r.subagentRequests, r.cost]), [
        ['Opus 5.5', 4, 1, 2],
        ['Haiku 5.5', 2, 2, 0.002],
        ['claude-new-model', 1, 0, null],
    ]);
    const parts = rows[0].parts;
    close(parts.input + parts.output + parts.writes + parts.reads, 2);
    assert.equal(rows[2].parts, null);
    assert.deepEqual(spendByModel(files, now - 30 * 60_000 + 15 * 60_000, now + 1), [], 'outside the period');
});

test("the plan's price: its US price, or the setting", () => {
    const files = [file('session', { 'claude-opus-5-5': [0, 0, 0, 0, 0, 1, 1] })];
    const buckets = new Map([[now - 10 * DAY, [0, 0, 0, 0, 1, 0]]]);
    const snap = { plan: 'Pro' };
    const v = modelsView(files, buckets, snap, 0, now);
    assert.deepEqual(v.plan, { name: 'Pro', count: 1, price: PLAN_PRICES.Pro, fromSetting: false, defaultPrice: 20 });
    assert.equal(PLAN_PRICES.Pro, 20);
    assert.deepEqual(modelsView(files, buckets, snap, 17, now).plan, { name: 'Pro', count: 1, price: 17, fromSetting: true, defaultPrice: 20 });
    assert.equal(modelsView(files, buckets, { plan: 'Team' }, 0, now).plan, null, 'no price known');
    // Several accounts: the cost of all of them against all their plans.
    assert.deepEqual(modelsView(files, buckets, snap, 0, now, ['Max 5x']).plan, { name: 'Pro + Max 5x', count: 2, price: 120, fromSetting: false, defaultPrice: 120 });
    assert.equal(modelsView(files, buckets, snap, 0, now, ['Team']).plan, null, 'one plan without a known price: no sum');
    assert.equal(modelsView(files, buckets, snap, 50, now, ['Team']).plan.price, 50, 'the setting is the total');
    assert.deepEqual(modelsView(files, buckets, null, 0, now, [], 'Pro').plan, { name: 'Pro', count: 1, price: 20, fromSetting: false, defaultPrice: 20 }, "no saved figures yet: the sign-in's plan");
    assert.deepEqual(v.periods.map((p) => p.key), ['today', 'week', 'month']);
    assert.equal(v.periods[1].cost, 1);
    // The files go back 10 days: the 30-day period covers only those.
    assert.ok(Math.abs(v.periods[2].coveredMs - 10 * DAY) < 60_000);
});

test('planPricesOf and remoteControlAvailable: the Settings tab\'s plan list, and when the RC tab can show', () => {
    const { planPricesOf, remoteControlAvailable } = require('../out/usageView');
    assert.deepEqual(planPricesOf([{ name: 'Main', plan: 'Pro' }, { name: 'Work', plan: 'Team' }, { name: 'Old', plan: null }]), [
        { name: 'Main', plan: 'Pro', price: 20 },
        { name: 'Work', plan: 'Team', price: null },
        { name: 'Old', plan: null, price: null },
    ]);
    assert.equal(remoteControlAvailable(true, 'plan'), true);
    assert.equal(remoteControlAvailable(true, 'api'), false, 'Remote Control needs a Claude plan sign-in');
    assert.equal(remoteControlAvailable(false, 'plan'), false);
});
