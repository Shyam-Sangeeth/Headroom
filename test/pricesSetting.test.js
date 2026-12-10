// The headroom.prices setting: filled in with the built-in prices, and any model's prices can be changed or added.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { builtInPriceSetting, setPrices, priceOf, priceKey, customPrices, contextWindowOf } = require('../out/prices');

test.after(() => {
    setPrices(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
});

test("the setting's default in package.json is the built-in table", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.deepEqual(pkg.contributes.configuration.properties['headroom.prices'].default, builtInPriceSetting());
});

test('the default changes nothing', () => {
    const before = priceKey();
    assert.equal(setPrices(builtInPriceSetting()), false);
    assert.equal(priceKey(), before);
    assert.equal(customPrices(), false);
});

test("a model's prices changed, a model added, a broken entry skipped", () => {
    const own = { input: 2.2, output: 11, cacheWrite5m: 2.75, cacheWrite1h: 4.4, cacheRead: 0.22 };
    assert.equal(setPrices({ 'us.anthropic.claude-sonnet-5-5': own, 'claude-new-1': own, 'claude-opus-5-5': { input: 1 } }), true);
    assert.equal(customPrices(), true);
    assert.deepEqual(priceOf('claude-sonnet-5-5'), { input: 2.2, output: 11, write5m: 2.75, write1h: 4.4, read: 0.22 });
    assert.equal(priceOf('claude-new-1').output, 11);
    assert.equal(contextWindowOf('claude-new-1'), 1_000_000);
    assert.equal(priceOf('claude-opus-5-5').input, 4); // the broken entry kept the built-in price
    assert.equal(setPrices(undefined), true);
    assert.equal(priceOf('claude-sonnet-5-5').input, 2);
});

test("Haiku 5.5's long-prompt price comes with the default and can be changed", () => {
    setPrices(undefined);
    assert.equal(priceOf('claude-haiku-5-5', 200_000).input, 0.5);
    const d = builtInPriceSetting()['claude-haiku-5-5'];
    setPrices({ 'claude-haiku-5-5': { ...d, longPrompt: { ...d.longPrompt, input: 0.6 } } });
    assert.equal(priceOf('claude-haiku-5-5', 200_000).input, 0.6);
    assert.equal(priceOf('claude-haiku-5-5', 1_000).input, 0.1);
    setPrices(undefined);
});

test('the Settings tab stores only the models whose prices differ from the list prices', () => {
    const { withPrice, withoutPrice } = require('../out/prices');
    setPrices(undefined);
    const one = withPrice(undefined, 'claude-sonnet-5-5', 'output', 11);
    assert.deepEqual(Object.keys(one), ['claude-sonnet-5-5']);
    assert.equal(one['claude-sonnet-5-5'].output, 11);
    assert.equal(one['claude-sonnet-5-5'].input, 2);
    // A whole table copied into settings.json shrinks to the changed model.
    const copied = { ...builtInPriceSetting(), 'claude-opus-5-5': { ...builtInPriceSetting()['claude-opus-5-5'], input: 3 } };
    assert.deepEqual(Object.keys(withPrice(copied, 'claude-opus-5-5', 'output', 18)), ['claude-opus-5-5']);
    // Setting it back to the list price, or resetting it, leaves nothing to store.
    assert.equal(withPrice(one, 'claude-sonnet-5-5', 'output', 10), undefined);
    assert.equal(withoutPrice(one, 'claude-sonnet-5-5'), undefined);
    // Haiku 5.5's long-prompt price.
    assert.equal(withPrice(undefined, 'claude-haiku-5-5', 'longPrompt.input', 0.6)['claude-haiku-5-5'].longPrompt.input, 0.6);
});

test("an entry written by hand that the editor can't read survives a change to another model", () => {
    const { withPrice } = require('../out/prices');
    setPrices(undefined);
    const own = withPrice({ 'claude-opus-5-5': { input: 3 } }, 'claude-sonnet-5-5', 'output', 11);
    assert.deepEqual(own['claude-opus-5-5'], { input: 3 });
    assert.equal(own['claude-sonnet-5-5'].output, 11);
});
