// The workflow tips: each habit found from made-up session files, and how often a tip may show.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { workflowTips, tipToShow, hiddenTips, TIP_KINDS, TIP_GAP_MS, TIP_QUIET_MS } = require('../out/workflowTips');
const { KIND_BUCKET_MS, BUCKET_MS } = require('../out/scanner');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse('2026-12-10T15:00:00Z');
const block = (t) => Math.floor(t / KIND_BUCKET_MS) * KIND_BUCKET_MS;
const midnight = (t) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
};

// A chat with nothing notable: used a minute ago, small context.
function chat(o = {}) {
    return {
        kind: 'session', sessionId: 'c1', file: 'c1.jsonl', aiTitle: 'Fix the parser', customTitle: null, lastPrompt: null,
        lastAt: NOW - MIN, mainAt: NOW - MIN, mtimeMs: NOW - MIN, context: 50_000, lastModel: 'claude-opus-5-5',
        pending: null, top: {}, tokens: {}, kinds: {}, models: {}, cwds: { 'c:/p/app': [5, 'C:/p/App'] }, limits: [],
        ...o,
    };
}

const kinds = (list) => list.map((t) => t.kind);

test('nothing notable, no tips', () => {
    assert.deepEqual(workflowTips([chat()], null, NOW, 'C:/home'), []);
});

test('reload: a large chat picked up again after a break', () => {
    const reload = (at, written, gapMs) => ({ [midnight(at)]: [{ at, tokens: [10, 500, written, 0, 1, 2], feed: 'reload', gapMs }] });
    const tips = workflowTips([chat({ top: reload(NOW - 5 * MIN, 300_000, 5 * HOUR) })], null, NOW, 'C:/home');
    assert.deepEqual(kinds(tips), ['reload']);
    assert.match(tips[0].text, /^We noticed you came back to "Fix the parser" after a 5-hour break.*301K tokens\. Consider /);
    assert.equal(tips[0].sessionId, 'c1');
    assert.deepEqual(kinds(workflowTips([chat({ top: reload(NOW - 5 * MIN, 60_000, 5 * HOUR) })], null, NOW, 'C:/home')), [], 'a small reload');
    assert.deepEqual(kinds(workflowTips([chat({ top: reload(NOW - 5 * MIN, 300_000, 20 * MIN) })], null, NOW, 'C:/home')), [], 'no break');
    assert.deepEqual(kinds(workflowTips([chat({ top: reload(NOW - 3 * HOUR, 300_000, 5 * HOUR) })], null, NOW, 'C:/home')), [], 'long ago');
    assert.deepEqual(kinds(workflowTips([chat({ top: reload(NOW + 5 * MIN, 300_000, 5 * HOUR) })], null, NOW, 'C:/home')), [], 'not yet');
});

test('big-context: a chat in use with a very large context', () => {
    assert.deepEqual(kinds(workflowTips([chat({ context: 600_000 })], null, NOW, 'C:/home')), ['big-context']);
    assert.match(workflowTips([chat({ context: 600_000 })], null, NOW, 'C:/home')[0].text, /carries 600K tokens of context/);
    assert.deepEqual(kinds(workflowTips([chat({ context: 300_000 })], null, NOW, 'C:/home')), [], 'not that large');
    assert.deepEqual(kinds(workflowTips([chat({ context: 600_000, mainAt: NOW - 2 * HOUR })], null, NOW, 'C:/home')), [], 'not in use now');
    const one = workflowTips([chat({ context: 600_000 })], null, NOW, 'C:/home')[0].key;
    assert.equal(workflowTips([chat({ context: 650_000 })], null, NOW + 10 * MIN, 'C:/home')[0].key, one, 'once per chat');
});

test('long-session: a chat used in 8 or more separate hours of the last day', () => {
    const spread = (hours) => Object.fromEntries(Array.from({ length: hours }, (_, i) => [Math.floor((NOW - i * HOUR - MIN) / BUCKET_MS) * BUCKET_MS, [10, 10, 10, 0, 1, 0.1]]));
    const tips = workflowTips([chat({ tokens: spread(9) })], null, NOW, 'C:/home');
    assert.deepEqual(kinds(tips), ['long-session']);
    assert.match(tips[0].text, /"Fix the parser" \(App\) has been in use in 9 separate hours/);
    assert.deepEqual(kinds(workflowTips([chat({ tokens: spread(5) })], null, NOW, 'C:/home')), [], 'a few hours');
});

test('shell: shell output a large share of the week', () => {
    const k = (shell, other) => ({ [block(NOW - HOUR)]: { shell: [shell, 0, 0, 0, 0, 1], edit: [other, 0, 0, 0, 0, 1] } });
    const tips = workflowTips([chat({ kinds: k(2_000_000, 1_000_000) })], null, NOW, 'C:/home');
    assert.deepEqual(kinds(tips), ['shell']);
    assert.match(tips[0].text, /were 67% of your tokens this week \(2\.0M\)/);
    assert.deepEqual(kinds(workflowTips([chat({ kinds: k(2_000_000, 8_000_000) })], null, NOW, 'C:/home')), [], 'a small share');
    assert.deepEqual(kinds(workflowTips([chat({ kinds: k(200_000, 100_000) })], null, NOW, 'C:/home')), [], 'few tokens');
});

test('opus-subagents: subagents running on Opus', () => {
    const sub = (model, requests) => ({ ...chat(), kind: 'subagent', models: { [block(NOW - HOUR)]: { [model]: [100, 100, 0, 0, 0, requests, 1] } } });
    const tips = workflowTips([chat(), sub('claude-opus-5-5', 12)], null, NOW, 'C:/home');
    assert.deepEqual(kinds(tips), ['opus-subagents']);
    assert.match(tips[0].text, /12 subagent requests ran on Opus/);
    assert.deepEqual(kinds(workflowTips([chat(), sub('claude-haiku-5-5', 40)], null, NOW, 'C:/home')), [], 'on Haiku');
    assert.deepEqual(kinds(workflowTips([chat(), sub('claude-opus-5-5', 3)], null, NOW, 'C:/home')), [], 'a few');
});

test("mcp-overhead: /usage says the servers weigh on every request, and they're hardly used", () => {
    const report = { at: NOW, signInWarning: null, periods: [{ label: 'Last 7d', summary: '', notes: [], tips: [{ percent: 16, text: "Turn off MCP servers you don't use", detail: '13k tokens per request' }] }] };
    const k = (mcp) => ({ [block(NOW - HOUR)]: { edit: [1_000_000, 0, 0, 0, 0, 1], 'mcp:github': [mcp, 0, 0, 0, 0, 0.1] } });
    const tips = workflowTips([chat({ kinds: k(1000) })], report, NOW, 'C:/home');
    assert.deepEqual(kinds(tips), ['mcp-overhead']);
    assert.match(tips[0].text, /\(13k tokens per request\), but MCP tools were only 0\.1%/);
    assert.deepEqual(kinds(workflowTips([chat({ kinds: k(100_000) })], report, NOW, 'C:/home')), [], 'used enough');
    assert.deepEqual(kinds(workflowTips([chat({ kinds: k(1000) })], null, NOW, 'C:/home')), [], 'no report');
});

test('tipToShow: one at a time, quiet at first, never a hidden kind or one already shown', () => {
    const tip = (kind, key = kind) => ({ kind, key, text: '', tab: 'usage', sessionId: null });
    const tips = [tip('shell'), tip('opus-subagents')];
    const never = () => false;
    const started = NOW - HOUR;
    assert.equal(tipToShow(tips, [], never, 0, started, NOW).kind, 'shell');
    assert.equal(tipToShow(tips, ['shell'], never, 0, started, NOW).kind, 'opus-subagents', 'hidden kind skipped');
    assert.equal(tipToShow(tips, [], (k) => k === 'shell', 0, started, NOW).kind, 'opus-subagents', 'shown already');
    assert.equal(tipToShow(tips, ['shell', 'opus-subagents'], never, 0, started, NOW), null);
    assert.equal(tipToShow(tips, [], never, NOW - TIP_GAP_MS + MIN, started, NOW), null, 'too soon after the last');
    assert.equal(tipToShow(tips, [], never, 0, NOW - TIP_QUIET_MS + MIN, NOW), null, 'VS Code just started');
});

test('hiddenTips: known kinds only', () => {
    assert.deepEqual(hiddenTips(undefined), []);
    assert.deepEqual(hiddenTips(['shell', 'nope', 3, 'reload']), ['reload', 'shell']);
});

test('the setting lists every kind of tip', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.deepEqual(pkg.contributes.configuration.properties['headroom.hiddenTips'].items.enum, [...TIP_KINDS]);
});
