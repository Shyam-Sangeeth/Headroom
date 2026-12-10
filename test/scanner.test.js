// The session-file scanner, on a made-up session in a temporary CLAUDE_CONFIG_DIR.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { Scanner, kindOfTool, kindsOf, tokensOf, topOf, modelsOf, readLines } = require('../out/scanner');
const { Readable } = require('stream');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-06T20:00:00Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const usage = (input, output, write, read) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: write, cache_read_input_tokens: read, cache_creation: { ephemeral_1h_input_tokens: write } });
const reply = (min, id, content, u) => ({ type: 'assistant', uuid: `r${min}`, timestamp: at(min), message: { id, model: 'claude-opus-5-5', role: 'assistant', content, usage: u } });
const typed = (min, text) => ({ type: 'user', uuid: `u${min}`, timestamp: at(min), origin: { kind: 'human' }, message: { role: 'user', content: text } });
const limitStop = (min, resetsAtMin, type = 'five_hour') => ({
    type: 'assistant', uuid: `l${min}`, timestamp: at(min), error: 'rate_limit', isApiErrorMessage: true,
    quotaLimits: { resetsAt: Math.floor((T0 + resetsAtMin * 60_000) / 1000), rateLimitType: type },
    message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
});

function scan(sessions) {
    for (const [name, records] of Object.entries(sessions)) {
        const file = path.join(dir, 'projects', 'C--proj', `${name}.jsonl`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    }
    return new Promise((resolve) => {
        const s = new Scanner(() => undefined, () => {});
        const done = () => {
            if (s.progress.total !== 0) return;
            const all = s.all();
            if (all.length < Object.keys(sessions).length) return;
            s.dispose();
            resolve(all);
        };
        s.on('progress', done);
        s.on('changed', done);
        s.start();
    });
}

test('reads a limit stop and who continued after it', async () => {
    const all = await scan({
        typedAfter: [typed(0, 'fix it'), reply(1, 'm1', [{ type: 'text', text: 'ok' }], usage(10, 20, 0, 0)), limitStop(2, 200), typed(210, 'continue')],
        hookAfter: [typed(0, 'fix it'), limitStop(2, 200), { ...typed(201, 'Your Claude usage limit has reset.'), origin: { kind: 'hook' } }],
        // Typed again before the reset and hit it again: the first stop was continued by you; the Limits tab merges
        // stops with the same reset into one entry (×2).
        retried: [typed(0, 'fix it'), limitStop(2, 200), typed(5, 'again'), limitStop(6, 200)],
        // Stopped again with nothing in between: the first stop is superseded.
        twice: [typed(0, 'fix it'), limitStop(2, 200), limitStop(3, 200)],
        stillWaiting: [typed(0, 'fix it'), limitStop(2, 200, 'seven_day')],
    });
    const by = Object.fromEntries(all.map((f) => [f.sessionId, f.limits]));
    assert.equal(by.typedAfter.length, 1);
    assert.equal(by.typedAfter[0].outcome, 'you');
    assert.equal(by.typedAfter[0].resetsAt, T0 + 200 * 60_000);
    assert.equal(by.typedAfter[0].limitType, 'five_hour');
    assert.equal(by.hookAfter[0].outcome, 'automatic');
    assert.equal(by.hookAfter[0].continuedVia, 'hook');
    assert.deepEqual(by.retried.map((l) => l.outcome), ['you', 'waiting']);
    assert.deepEqual(by.twice.map((l) => l.outcome), ['superseded', 'waiting']);
    assert.equal(by.stillWaiting[0].outcome, 'waiting');
    assert.equal(by.stillWaiting[0].limitType, 'seven_day');
});

test('counts a streamed reply once', async () => {
    const u = usage(100, 50, 1000, 20000);
    const all = await scan({
        streamed: [typed(0, 'hi'), reply(1, 'same', [{ type: 'thinking', thinking: '…' }], u), reply(1, 'same', [{ type: 'text', text: 'hello' }], u)],
    });
    const f = all.find((x) => x.sessionId === 'streamed');
    const total = Object.values(tokensOf(f)).reduce((a, t) => a.map((v, i) => v + t[i]), [0, 0, 0, 0, 0]);
    assert.deepEqual(total, [100, 50, 1000, 20000, 1]);
    // Priced once, as Opus 5.5 with the 1-hour cache: 100 x $4 + 50 x $20 + 1,000 x $8 + 20,000 x $0.20 per million.
    const cost = Object.values(tokensOf(f)).reduce((a, t) => a + t[5], 0);
    assert.ok(Math.abs(cost - 0.0134) < 1e-9, `cost ${cost}`);
    const models = Object.values(modelsOf(f)).flatMap((m) => Object.entries(m));
    assert.deepEqual(models.map(([k, t]) => [k, t.slice(0, 6)]), [['claude-opus-5-5', [100, 50, 0, 1000, 20000, 1]]]);
});

test('keeps the largest requests, with what fed them and the break before', async () => {
    const all = await scan({
        bigs: [
            typed(0, 'start'),
            reply(1, 'm1', [{ type: 'text', text: 'a' }], usage(10, 50, 30000, 0)),
            typed(200, 'back after a break'),
            reply(201, 'm2', [{ type: 'tool_use', name: 'Bash', input: {} }], usage(5, 300, 200000, 10000)),
            reply(202, 'm3', [{ type: 'text', text: 'b' }], usage(2000, 100, 500, 230000)),
        ],
        'bigs/subagents/agent-1': [reply(203, 's1', [{ type: 'text', text: 'x' }], usage(4, 10, 25000, 0))],
    });
    const main = all.find((f) => f.sessionId === 'bigs' && f.kind === 'session');
    // m3 is still the open reply: topOf counts it too.
    assert.deepEqual(topOf(main).map((r) => [r.feed, r.gapMs]), [['reload', 200 * 60_000], ['reload', null], ['shell', 60_000]]);
    assert.deepEqual(topOf(main)[0].tokens.slice(0, 5), [5, 300, 200000, 10000, 1]);
    const sub = all.find((f) => f.sessionId === 'bigs' && f.kind === 'subagent');
    assert.deepEqual(topOf(sub).map((r) => r.feed), ['agent']);
});

test("a long session's old giants don't crowd out this week's big requests", async () => {
    const old = Array.from({ length: 12 }, (_, i) => reply(-10 * 1440 + i, `old${i}`, [{ type: 'text', text: 'x' }], usage(0, 0, 500000 + i, 0)));
    const all = await scan({ longrun: [typed(-10 * 1440 - 1, 'start'), ...old, typed(4, 'today'), reply(5, 'new', [{ type: 'text', text: 'y' }], usage(0, 0, 30000, 0))] });
    const top = topOf(all.find((f) => f.sessionId === 'longrun'));
    assert.equal(top.length, 9, '8 from the old day, 1 from today');
    assert.ok(top.some((r) => r.tokens[2] === 30000), "today's request is kept");
});

test("the conversation's model comes from its own replies, not a subagent's in the same file", async () => {
    const sub = { ...reply(3, 'side', [{ type: 'text', text: 'x' }], usage(1, 1, 0, 0)), isSidechain: true };
    sub.message = { ...sub.message, model: 'claude-haiku-4-5' };
    const all = await scan({ withside: [typed(0, 'hi'), reply(1, 'main', [{ type: 'text', text: 'ok' }], usage(10, 20, 3000, 0)), sub] });
    const f = all.find((x) => x.sessionId === 'withside');
    assert.equal(f.lastModel, 'claude-opus-5-5');
    assert.equal(f.context, 3010, 'the context is the main reply\'s too');
});

test("a scanner made for another account's folder reads that folder, not the one Headroom follows", async () => {
    const other = path.join(dir, 'other-account');
    const file = path.join(other, 'projects', 'C--proj', 'elsewhere.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [typed(0, 'hi'), limitStop(1, 60)].map((r) => JSON.stringify(r)).join(String.fromCharCode(10)) + String.fromCharCode(10));
    const all = await new Promise((resolve) => {
        const s = new Scanner(() => undefined, () => {}, other);
        const done = () => {
            if (s.progress.total !== 0 || s.all().length === 0) return;
            s.dispose();
            resolve(s.all());
        };
        s.on('progress', done);
        s.on('changed', done);
        s.start();
    });
    assert.deepEqual(all.map((f) => path.basename(f.file)), ['elsewhere.jsonl']);
    assert.equal(all[0].limits.length, 1);
});

test("an open turn: Claude's reply called a tool, or a prompt or tool result has no answer yet", async () => {
    const u = usage(10, 10, 0, 0);
    const stop = (min, reason, content = [{ type: 'text', text: 'ok' }]) => ({ ...reply(min, `m${min}`, content, u), message: { ...reply(min, `m${min}`, content, u).message, stop_reason: reason } });
    const result = (min) => ({ type: 'user', uuid: `t${min}`, timestamp: at(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'done' }] } });
    const say = (min, text) => ({ ...typed(min, text), uuid: `s${min}` });
    // Each case in a file of its own; the folder holds the other tests' files too.
    let cases = 0;
    const open = async (records) => {
        const name = `turn-${++cases}`;
        const all = await scan({ [name]: records });
        return all.find((f) => path.basename(f.file) === `${name}.jsonl`).turnOpen;
    };
    assert.equal(await open([typed(0, 'Fix it')]), true, 'a prompt Claude has yet to answer');
    assert.equal(await open([typed(0, 'Fix it'), stop(1, 'tool_use', [{ type: 'tool_use', name: 'Bash', input: {} }])]), true, 'a tool running');
    assert.equal(await open([typed(0, 'Fix it'), stop(1, 'tool_use'), result(2)]), true, "a tool's result, before Claude's next reply");
    assert.equal(await open([typed(0, 'Fix it'), stop(1, 'tool_use'), result(2), stop(3, 'end_turn')]), false, 'the turn ended');
    assert.equal(await open([typed(0, 'Fix it'), stop(1, 'tool_use'), say(2, '[Request interrupted by user for tool use]')]), false, 'Esc');
    assert.equal(await open([typed(0, 'Fix it'), stop(1, 'end_turn'), say(2, '<command-name>/usage</command-name>')]), false, 'a slash command');
    assert.equal(await open([typed(0, 'Fix it'), limitStop(1, 60)]), false, 'a limit stopped it');
});

test('owners: a shared chat reopened on another account changes owner from then on, and its limit stop says whose', async () => {
    const u = usage(10, 10, 0, 0);
    const owner = (id) => ({ type: 'session-owner', accountUuid: id, organizationUuid: 'org', sessionId: 'shared-chat' });
    const [f] = (await scan({ 'shared-chat': [owner('main-id'), typed(0, 'Fix it'), reply(1, 'm1', [{ type: 'text', text: 'ok' }], u), owner('main-id'), limitStop(2, 60), owner('work-id'), typed(70, 'go on'), reply(71, 'm2', [{ type: 'text', text: 'ok' }], u)] })).filter((x) => x.sessionId === 'shared-chat');
    assert.deepEqual(f.owners.map(([, id]) => id), ['main-id', 'work-id'], 'one entry per change');
    assert.equal(f.owners[0][0], 1, 'owned from the start');
    assert.ok(f.owners[1][0] > Date.parse(at(1)) && f.owners[1][0] <= Date.parse(at(70)), "the change starts after Main's last reply");
    assert.equal(f.limits[0].owner, 'main-id');
});

test("a compaction sets the context to its new size until the next reply", async () => {
    const boundary = (min, post) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at(min), compactMetadata: { trigger: 'manual', preTokens: 700000, postTokens: post } });
    const big = usage(700000, 10, 0, 0);
    const small = usage(30000, 10, 0, 0);
    const get = async (name, records) => (await scan({ [name]: records })).find((f) => path.basename(f.file) === `${name}.jsonl`).context;
    assert.equal(await get('compact-1', [typed(0, 'hi'), reply(1, 'c1', [{ type: 'text', text: 'ok' }], big)]), 700000, 'before');
    assert.equal(await get('compact-2', [typed(0, 'hi'), reply(1, 'c1', [{ type: 'text', text: 'ok' }], big), boundary(2, 25000)]), 25000, 'after /compact');
    assert.equal(await get('compact-3', [typed(0, 'hi'), reply(1, 'c1', [{ type: 'text', text: 'ok' }], big), boundary(2, 25000), typed(3, 'go on'), reply(4, 'c2', [{ type: 'text', text: 'ok' }], small)]), 30000, 'the next reply');
});

test('remote: the latest bridge-session record says which Remote Control link the chat has, and an empty one ends it', async () => {
    const bridge = (id) => ({ type: 'bridge-session', sessionId: 'rc', bridgeSessionId: id, lastSequenceNum: 0 });
    const u = usage(10, 10, 0, 0);
    const get = async (name, records) => (await scan({ [name]: records })).find((f) => path.basename(f.file) === `${name}.jsonl`).remote ?? null;
    assert.equal(await get('rc-none', [typed(0, 'hi'), reply(1, 'r1', [{ type: 'text', text: 'ok' }], u)]), null, 'never on');
    assert.equal(await get('rc-on', [bridge('cse_a'), typed(0, 'hi'), reply(1, 'r1', [{ type: 'text', text: 'ok' }], u), bridge('cse_a')]), 'cse_a', 'on');
    assert.equal(await get('rc-off', [bridge('cse_a'), typed(0, 'hi'), reply(1, 'r1', [{ type: 'text', text: 'ok' }], u), bridge('')]), null, 'turned off, or the chat closed');
});

test("a record's marker text inside another record (a tool call's input) doesn't hide that record", async () => {
    // JSON.stringify writes the tool's input object unescaped, so its "type":"bridge-session" is the marker's very text.
    const call = (type) => [{ type: 'tool_use', id: 't1', name: 'mcp__notes__save', input: { type, note: 'x' } }];
    const get = async (name, type) => (await scan({ [name]: [typed(0, 'hi'), reply(1, 'm1', call(type), usage(1000, 50, 0, 0))] })).find((f) => path.basename(f.file) === `${name}.jsonl`);
    for (const type of ['bridge-session', 'session-owner']) {
        const f = await get(`marker-${type}`, type);
        assert.equal(f.context, 1000, `${type}: the reply is read`);
        assert.equal(f.remote ?? null, null, `${type}: no Remote Control link`);
        assert.equal(f.owners?.length ?? 0, 0, `${type}: no owner`);
    }
});

test('sorts tools into kinds', () => {
    assert.equal(kindOfTool('Read', {}), 'read');
    assert.equal(kindOfTool('Grep', {}), 'read');
    assert.equal(kindOfTool('Edit', {}), 'edit');
    assert.equal(kindOfTool('Bash', {}), 'shell');
    assert.equal(kindOfTool('mcp__rea__open_binary', {}), 'mcp:rea');
    assert.equal(kindOfTool('Skill', { skill: 'dataviz' }), 'skill:dataviz');
});

test("a kind's dollars leave out its cache reads, as its tokens do", async () => {
    const all = await scan({
        mcpCost: [
            typed(0, 'look it up'),
            reply(1, 'm1', [{ type: 'tool_use', name: 'mcp__github__search', input: {} }], usage(10, 100, 0, 0)),
            // Fed by the MCP result: 1,000 input and 2,000 cache writes are the result's; the 500,000 cache reads are
            // the conversation read again.
            reply(2, 'm2', [{ type: 'text', text: 'found it' }], usage(1000, 50, 2000, 500000)),
        ],
    });
    const f = all.find((x) => x.sessionId === 'mcpCost');
    const mcp = Object.values(kindsOf(f)).reduce((a, ks) => (ks['mcp:github'] ? a.map((v, i) => v + ks['mcp:github'][i]) : a), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(mcp.slice(0, 4), [1000, 100, 2000, 500000]);
    // Opus 5.5: m1's output 100 x $20, then m2's input 1,000 x $4 and 1-hour writes 2,000 x $8, per million. The
    // reads (500,000 x $0.20 = $0.10) aren't in it.
    assert.ok(Math.abs(mcp[5] - 0.022) < 1e-9, `cost ${mcp[5]}`);
});

test('readLines: complete lines only, and how far a failed read got', async () => {
    const file = path.join(dir, 'lines.txt');
    fs.writeFileSync(file, ['one', 'two', 'three'].join(String.fromCharCode(10)));
    const seen = [];
    assert.deepEqual(await readLines(file, 0, (l) => seen.push(l.toString())), { offset: 8, complete: true });
    assert.deepEqual(seen, ['one', 'two'], 'the unfinished last line waits');
    assert.deepEqual(await readLines(path.join(dir, 'missing.txt'), 5, () => {}), { offset: 5, complete: false });

    // A read that fails after two lines: their offset is kept, so they aren't read (and counted) again.
    const real = fs.createReadStream;
    fs.createReadStream = () => {
        const r = new Readable({ read() {} });
        r.push(Buffer.from(['a', 'bb', 'ccc'].join(String.fromCharCode(10))));
        setImmediate(() => r.destroy(new Error('EBUSY')));
        return r;
    };
    try {
        const got = [];
        assert.deepEqual(await readLines(file, 0, (l) => got.push(l.toString())), { offset: 5, complete: false });
        assert.deepEqual(got, ['a', 'bb']);
    } finally {
        fs.createReadStream = real;
    }
});

test('the scan cache is saved when the scanner stops, not after every read', async () => {
    const file = path.join(dir, 'projects', 'C--proj', 'saves.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(typed(0, 'hi')) + String.fromCharCode(10));
    const saves = [];
    const s = new Scanner(() => undefined, (data) => saves.push(data));
    await new Promise((resolve) => {
        s.on('progress', () => s.progress.total === 0 && s.all().some((f) => f.sessionId === 'saves') && resolve());
        s.start();
    });
    assert.equal(saves.length, 0, 'not saved straight after the read');
    s.dispose();
    assert.equal(saves.length, 1, 'saved once when it stops');
    assert.ok(saves[0].sessions.some((f) => f.sessionId === 'saves'));
});
