// The context window Claude Code measures a conversation against (/context): the model's own, or its auto-compact
// window when one is set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { parseWindow, compactWindowSet, windowFor } = require('../out/contextWindow');
const { cacheStates, HOUR } = require('../out/usageMath');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('sizes as Claude Code writes them', () => {
    assert.equal(parseWindow('500k'), 500_000);
    assert.equal(parseWindow('500K'), 500_000);
    assert.equal(parseWindow('1m'), 1_000_000);
    assert.equal(parseWindow('200000'), 200_000);
    assert.equal(parseWindow(300000), 300_000);
    assert.equal(parseWindow('auto'), null);
    assert.equal(parseWindow('50k'), null); // below Claude Code's 100,000
    assert.equal(parseWindow(''), null);
    assert.equal(parseWindow(undefined), null);
});

test('the environment variable wins, then the model setting, then the top-level one', () => {
    const settings = { autoCompactWindow: 800000, modelSettings: { 'claude-sonnet-5-5': { autoCompactWindow: '600k' } } };
    assert.equal(compactWindowSet('claude-sonnet-5-5', { env: [undefined, '500k'], settings }), 500_000);
    assert.equal(compactWindowSet('claude-sonnet-5-5', { env: [], settings }), 600_000);
    assert.equal(compactWindowSet('claude-sonnet-5-5-20261101', { env: [], settings }), 600_000);
    assert.equal(compactWindowSet('claude-opus-5-5', { env: [], settings }), 800_000);
    assert.equal(compactWindowSet('claude-opus-5-5', { env: ['auto'], settings }), null);
    assert.equal(compactWindowSet('claude-opus-5-5', { env: [], settings: {} }), null);
});

test("Bedrock's and Vertex's spellings of a model count as the model (a work Mac on Bedrock, 2026-12-10)", () => {
    const { modelKey, priceOf } = require('../out/prices');
    assert.equal(modelKey('us.anthropic.claude-sonnet-5-5'), 'claude-sonnet-5-5');
    assert.equal(modelKey('anthropic.claude-haiku-5-5-20261101-v1:0'), 'claude-haiku-5-5');
    assert.equal(modelKey('us.anthropic.claude-opus-5-5[1m]'), 'claude-opus-5-5');
    assert.equal(modelKey('claude-sonnet-5-5@20261101'), 'claude-sonnet-5-5');
    assert.equal(modelKey('claude-opus-5-5-20261101'), 'claude-opus-5-5');
    assert.ok(priceOf('us.anthropic.claude-sonnet-5-5'));
    const settings = { modelSettings: { 'claude-haiku-5-5': { autoCompactWindow: 100000 } } };
    assert.equal(compactWindowSet('us.anthropic.claude-haiku-5-5', { env: [], settings }), 100_000);
    assert.equal(windowFor('us.anthropic.claude-sonnet-5-5', { env: ['500000'], settings }), 500_000);
});

test("never more than the model's own window", () => {
    assert.equal(windowFor('claude-sonnet-5-5', { env: ['500k'], settings: {} }), 500_000);
    assert.equal(windowFor('claude-haiku-4-5', { env: ['500k'], settings: {} }), 200_000);
    assert.equal(windowFor('claude-opus-5-5', { env: [], settings: {} }), 1_000_000);
    assert.equal(windowFor('claude-opus-9-9', { env: ['500k'], settings: {} }), 500_000);
    assert.equal(windowFor(null, { env: [], settings: {} }), null);
});

test('the Cache tab shows 12% where /context does: 62.3K of a 500K window', () => {
    const now = Date.now();
    const files = [{ kind: 'session', sessionId: 'a', mainAt: now - HOUR / 2, lastModel: 'claude-sonnet-5-5', context: 62300, cacheTtlMs: HOUR, aiTitle: 'a', cwds: {} }];
    const sources = { env: ['500k'], settings: {} };
    const [row] = cacheStates(files, now, HOUR, os.homedir(), (m) => windowFor(m, sources));
    assert.equal(row.window, 500_000);
    assert.equal(Math.round((row.context / row.window) * 100), 12);
});

test("a value Claude Code wouldn't take leaves the settings in charge; 'auto' means the model's window", () => {
    const settings = { autoCompactWindow: 500000 };
    assert.equal(compactWindowSet('claude-opus-5-5', { env: ['50000'], settings }), 500_000);
    assert.equal(compactWindowSet('claude-opus-5-5', { env: ['lots'], settings }), 500_000);
    assert.equal(compactWindowSet('claude-opus-5-5', { env: ['auto'], settings }), null);
});

test("each conversation goes by its own account's window", () => {
    const now = Date.now();
    const s = (id, accountId) => ({ kind: 'session', sessionId: id, mainAt: now - HOUR / 2, lastModel: 'claude-sonnet-5-5', context: 100000, cacheTtlMs: HOUR, aiTitle: id, cwds: {}, accountId });
    const byAccount = { main: { env: ['500k'], settings: {} }, work: { env: [], settings: {} } };
    const rows = cacheStates([s('a', undefined), s('b', 'work')], now, HOUR, os.homedir(), (m, f) => windowFor(m, byAccount[f.accountId ?? 'main']));
    assert.deepEqual(rows.map((r) => [r.id, r.window]).sort(), [['a', 500_000], ['b', 1_000_000]]);
});

test('GovCloud model ids count too', () => {
    const { modelKey } = require('../out/prices');
    assert.equal(modelKey('us-gov.anthropic.claude-sonnet-5-5-20261101-v1:0'), 'claude-sonnet-5-5');
});

test("a model's own \"auto\" means its full window, not the top-level setting", () => {
    const settings = { autoCompactWindow: 200000, modelSettings: { 'claude-opus-5-5': { autoCompactWindow: 'auto' } } };
    assert.equal(compactWindowSet('claude-opus-5-5', { env: [], settings }), null);
    assert.equal(windowFor('claude-opus-5-5', { env: [], settings }), 1_000_000);
    assert.equal(compactWindowSet('claude-sonnet-5-5', { env: [], settings }), 200_000);
});

test("windowsByAccount: each account's settings, the active one's for files that name none", () => {
    const { windowsByAccount } = require('../out/contextWindow');
    const accounts = [{ id: 'main', folder: '/main', active: true }, { id: 'work', folder: '/work', active: false }];
    const settings = { '/main': { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000' } }, '/work': { autoCompactWindow: 300000 } };
    let reads = 0;
    const of = windowsByAccount(accounts, (f) => (reads++, settings[f]), undefined, {});
    assert.equal(of('claude-opus-5-5', {}), 500_000);
    assert.equal(of('claude-opus-5-5', { accountId: 'work' }), 300_000);
    assert.equal(of('claude-opus-5-5', { accountId: 'gone' }), 500_000);
    of('claude-opus-5-5', { accountId: 'work' });
    assert.equal(reads, 2); // each account's settings read once
});
