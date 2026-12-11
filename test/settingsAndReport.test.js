// Editing Claude Code's settings file, reading its usage figures, and parsing /usage's output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const settings = require('../out/claudeSettings');
const { readUsage, readAccount, remoteControlLinks } = require('../out/claudeUsage');
const { parseUsageReport, signInRecheck, usageRunDue, nextUsageRuns, REPORT_MAX_AGE_MS, IDLE_MAX_AGE_MS, SIGN_IN_RECHECK_MS } = require('../out/usageReport');
const FILE = path.join(dir, 'settings.json');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the switch changes only its own key', () => {
    fs.writeFileSync(FILE, JSON.stringify({ model: 'opus', hooks: { Stop: [] } }));
    settings.writeAutoContinue(true);
    assert.deepEqual(JSON.parse(fs.readFileSync(FILE, 'utf8')), { model: 'opus', hooks: { Stop: [] }, autoContinueAtUsageLimit: true });
    assert.equal(settings.readAutoContinue(), true);
});

test("setting the same value again doesn't rewrite the file", () => {
    const before = fs.statSync(FILE).mtimeMs;
    fs.utimesSync(FILE, new Date(0), new Date(0));
    settings.writeAutoContinue(true);
    assert.equal(fs.statSync(FILE).mtimeMs, 0);
    assert.ok(before > 0);
});

test('a missing file is created', () => {
    fs.rmSync(FILE);
    assert.equal(settings.readAutoContinue(), null);
    settings.writeAutoContinue(false);
    assert.deepEqual(JSON.parse(fs.readFileSync(FILE, 'utf8')), { autoContinueAtUsageLimit: false });
});

test('a file saved with a byte-order mark still reads', () => {
    fs.writeFileSync(FILE, '﻿{"autoContinueAtUsageLimit": true}');
    assert.equal(settings.readAutoContinue(), true);
});

test("a file with comments isn't rewritten", () => {
    const text = '{ /* mine */ "model": "opus" }';
    fs.writeFileSync(FILE, text);
    assert.throws(() => settings.writeAutoContinue(true));
    assert.equal(fs.readFileSync(FILE, 'utf8'), text);
});

test('a settings file that is a link (dotfiles) is written where it points, and stays a link', (t) => {
    const real = path.join(dir, 'dotfiles-settings.json');
    fs.writeFileSync(real, JSON.stringify({ model: 'opus' }));
    fs.rmSync(FILE, { force: true });
    try {
        fs.symlinkSync(real, FILE, 'file');
    } catch {
        // Windows makes file links only with Developer Mode or as administrator.
        fs.rmSync(real);
        return t.skip("this PC can't make file links");
    }
    settings.writeAutoContinue(true);
    assert.ok(fs.lstatSync(FILE).isSymbolicLink(), 'still a link');
    assert.deepEqual(JSON.parse(fs.readFileSync(real, 'utf8')), { model: 'opus', autoContinueAtUsageLimit: true });
    fs.rmSync(FILE);
    fs.rmSync(real);
});

test('readUsage reads the cached figures and the plan', () => {
    fs.writeFileSync(
        path.join(dir, '.claude.json'),
        JSON.stringify({
            oauthAccount: { organizationRateLimitTier: 'default_claude_ai' },
            cachedUsageUtilization: {
                fetchedAtMs: 1796600000000,
                utilization: {
                    five_hour: { utilization: 10, utilization_precise: 9.1, resets_at: '2026-12-07T10:50:00Z' },
                    seven_day: { utilization: 23, utilization_precise: 22.4, resets_at: '2026-12-12T17:59:00Z' },
                    extra_usage: { is_enabled: false, user_disabled: true },
                },
            },
        }),
    );
    const u = readUsage();
    assert.equal(u.fetchedAt, 1796600000000);
    assert.equal(u.plan, 'Pro');
    assert.equal(u.fiveHour.percent, 10);
    assert.equal(u.fiveHour.precise, 9.1);
    assert.equal(u.fiveHour.resetsAt, Date.parse('2026-12-07T10:50:00Z'));
    assert.equal(u.weekly.percent, 23);
    assert.equal(u.credits.enabled, false);
    assert.equal(u.credits.offReason, 'Turned off in your Claude account');
});

test('parseUsageReport reads the tips and the sign-in warning', () => {
    // As printed by Claude Code 2.1.337.
    const stdout = [
        'Current session: 8% used',
        '',
        "What's contributing to your usage?",
        'Last 24h · 412 requests · 5 sessions',
        '  76%  Start fresh when you switch tasks · run /clear',
        '  21%  Turn off MCP servers you don\'t use · 9k tokens per request',
        '  Top skills: /dataviz 4%',
        'Last 7 days · 1180 requests · 6 sessions',
        '  81%  Review sessions active over many hours',
    ].join('\r\n');
    const stderr = 'Warning: this sign-in ends between 2026-12-20 and 2026-12-23 (in 2 days at the earliest). Renewing it does not move those dates.\n';
    const r = parseUsageReport(stdout, stderr, 123);
    assert.equal(r.at, 123);
    assert.match(r.signInWarning, /^this sign-in ends between 2026-12-20 and 2026-12-23/);
    assert.equal(r.periods.length, 2);
    assert.deepEqual(r.periods[0].tips[0], { percent: 76, text: 'Start fresh when you switch tasks', detail: 'run /clear' });
    assert.deepEqual(r.periods[0].notes, ['Top skills: /dataviz 4%']);
    assert.deepEqual(r.periods[1].tips[0], { percent: 81, text: 'Review sessions active over many hours', detail: null });
});

test('parseUsageReport copes with no tips and no warning', () => {
    assert.deepEqual(parseUsageReport('Current session: 8% used\n', '', 1), { at: 1, signInWarning: null, periods: [] });
});

test('the account: each Claude plan, or API billing', () => {
    const config = (data) => fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify(data));
    const account = (o, extra = {}) => {
        config({ oauthAccount: o, ...extra });
        const { billing, plan } = readAccount();
        return { billing, plan };
    };
    assert.deepEqual(account({ organizationType: 'claude_pro', organizationRateLimitTier: 'default_claude_ai' }), { billing: 'plan', plan: 'Pro' });
    assert.deepEqual(account({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' }), { billing: 'plan', plan: 'Max 20x' });
    assert.deepEqual(account({ organizationType: 'claude_max' }), { billing: 'plan', plan: 'Max' });
    assert.deepEqual(account({ organizationType: 'claude_team' }), { billing: 'plan', plan: 'Team' });
    assert.deepEqual(account({ organizationType: 'claude_enterprise' }), { billing: 'plan', plan: 'Enterprise' });
    // An Anthropic Console organization, or no Claude sign-in at all (an API key): charged per token.
    assert.deepEqual(account({ organizationType: 'console_org' }), { billing: 'api', plan: null });
    config({ numStartups: 3 });
    assert.deepEqual((({ billing, plan }) => ({ billing, plan }))(readAccount()), { billing: 'api', plan: null });
    // Plan-limit figures are a plan's, even when the organization's type isn't one Headroom knows.
    assert.deepEqual(account({ organizationType: 'claude_new_plan' }, { cachedUsageUtilization: { fetchedAtMs: 1, utilization: {} } }), { billing: 'plan', plan: null });
    // The parsed file is kept until it changes, even a change of the same size with the modified time put back.
    const file = path.join(dir, '.claude.json');
    const fixed = new Date(Date.now() - 60_000);
    config({ oauthAccount: { organizationType: 'claude_max' } });
    fs.utimesSync(file, fixed, fixed);
    assert.equal(readAccount().plan, 'Max');
    config({ oauthAccount: { organizationType: 'claude_pro' } });
    assert.equal(fs.statSync(file).size, JSON.stringify({ oauthAccount: { organizationType: 'claude_max' } }).length);
    fs.utimesSync(file, fixed, fixed);
    assert.equal(readAccount().plan, 'Pro');
    // No config file at all: Claude Code isn't set up yet, so nothing is hidden.
    fs.rmSync(path.join(dir, '.claude.json'));
    assert.deepEqual((({ billing, plan }) => ({ billing, plan }))(readAccount()), { billing: 'plan', plan: null });
});

test('a sign-in warning is checked again once ~/.claude.json has changed since the report', () => {
    const warned = { at: 1_000_000, signInWarning: 'this sign-in ends between 2026-12-20 and 2026-12-23', periods: [] };
    assert.equal(signInRecheck(warned, 1_000_000 + 60_000), true, 'signed in again since');
    assert.equal(signInRecheck(warned, 1_000_000 + 500), false, "the run's own write of the file");
    assert.equal(signInRecheck(warned, 900_000), false, 'nothing changed since');
    assert.equal(signInRecheck({ ...warned, signInWarning: null }, 2_000_000), false, 'no warning, no hurry');
    assert.equal(signInRecheck(null, 2_000_000), false);
});

test("the background /usage run's schedule, which the countdowns show", () => {
    const MIN = 60_000;
    const base = { intervalMs: 5 * MIN, fetchedAt: 1_000_000_000, lastReplyAt: 0, reportAt: 1_000_000_000, recheck: false, apiBilling: false };
    // No reply since the figures were saved: they're due after 30 minutes; after a reply, after the set 5.
    assert.equal(usageRunDue(base).figuresAt, base.fetchedAt + IDLE_MAX_AGE_MS);
    assert.equal(usageRunDue({ ...base, lastReplyAt: base.fetchedAt + MIN }).figuresAt, base.fetchedAt + 5 * MIN);
    assert.equal(usageRunDue({ ...base, stopped: true }).figuresAt, base.fetchedAt + 5 * MIN, 'a stopped chat: watch for an early reset at the set minutes');
    assert.equal(usageRunDue({ ...base, fetchedAt: null }).figuresAt, 0, 'no figures yet: due now');
    assert.equal(usageRunDue(base).reportAt, base.reportAt + REPORT_MAX_AGE_MS);
    assert.equal(usageRunDue({ ...base, recheck: true }).reportAt, 0, 'a sign-in warning to check: due now');
    assert.equal(usageRunDue({ ...base, apiBilling: true }).figuresAt, null);

    // The next runs: the figures' run brings a new report too, and the lock holds a run back after another.
    assert.deepEqual(nextUsageRuns(base, null), { figures: base.fetchedAt + IDLE_MAX_AGE_MS, report: base.fetchedAt + IDLE_MAX_AGE_MS });
    const justRan = base.fetchedAt + 29 * MIN;
    assert.equal(nextUsageRuns(base, justRan).figures, justRan + 5 * MIN, 'a run a minute ago holds the next back 5 minutes');
    assert.deepEqual(nextUsageRuns({ ...base, apiBilling: true }, null), { figures: null, report: base.reportAt + REPORT_MAX_AGE_MS });
    assert.equal(nextUsageRuns({ ...base, apiBilling: true, recheck: true }, justRan).report, justRan + SIGN_IN_RECHECK_MS);
});

test('remoteControlLinks: the links in replBridgePlaceholders whose Claude process is running', () => {
    const file = path.join(dir, 'rc.claude.json');
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_live: { pid: 11, createdAt: 1 }, cse_dead: { pid: 22 }, cse_bad: {} } }));
    assert.deepEqual([...remoteControlLinks(file, (pid) => pid === 11, 0)], ['cse_live']);
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_gone: { pid: 2147483000 } } }));
    assert.deepEqual([...remoteControlLinks(file)], [], 'by default it checks the real processes: no such pid');
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_me: { pid: process.pid } } }));
    assert.deepEqual([...remoteControlLinks(file)], ['cse_me'], 'this test is running');
    assert.deepEqual([...remoteControlLinks(path.join(dir, 'missing.json'))], [], 'no file');
    fs.writeFileSync(file, JSON.stringify({ other: 1 }));
    assert.deepEqual([...remoteControlLinks(file)], [], 'no links recorded');
});

test('remoteControlLinks: a link made before the computer started is a leftover, and an unknown form is null', () => {
    const file = path.join(dir, 'rc2.claude.json');
    const boot = 1_000_000_000;
    const alive = () => true;
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_old: { pid: 11, createdAt: boot - 3_600_000 }, cse_new: { pid: 12, createdAt: boot + 5000 }, cse_nodate: { pid: 13 } } }));
    assert.deepEqual([...remoteControlLinks(file, alive, boot)].sort(), ['cse_new', 'cse_nodate'], 'its pid may be another program by now');
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_a: { process: { id: 11 } } } }));
    assert.equal(remoteControlLinks(file, alive, boot), null, 'entries without a pid: the form changed');
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: ['cse_a'] }));
    assert.equal(remoteControlLinks(file, alive, boot), null, 'not an object');
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: {} }));
    assert.deepEqual([...remoteControlLinks(file, alive, boot)], [], 'none open');
});

test("remoteControlLinks: the process that started at procStart decides, and a file being written throws", () => {
    const file = path.join(dir, 'rc3.claude.json');
    const boot = 1_000_000_000;
    const alive = () => true;
    fs.writeFileSync(file, JSON.stringify({ replBridgePlaceholders: { cse_same: { pid: 11, procStart: '111', createdAt: boot - 3_600_000 }, cse_other: { pid: 12, procStart: '222', createdAt: boot + 5000 }, cse_unknown: { pid: 13, procStart: '333', createdAt: boot - 3_600_000 } } }));
    const same = (pid, start) => (pid === 11 ? start === '111' : pid === 12 ? false : undefined);
    // Fast Startup keeps the uptime across a shutdown, so a known same process wins over the boot time; an unknown one
    // falls back to it.
    assert.deepEqual([...remoteControlLinks(file, alive, boot, same)].sort(), ['cse_same'], 'cse_other: its pid is another process now');
    fs.writeFileSync(file, '{"replBridgePlaceholders": {"cse_a": {"pid": 1');
    assert.throws(() => remoteControlLinks(file, alive, boot), 'half written: the caller keeps its last answer');
});

test('processStarts: when each pid started, as Claude Code writes procStart', async () => {
    const { processStarts, parseProcessStarts } = require('../out/processStart');
    assert.deepEqual([...parseProcessStarts('12 134414128011481404\r\nnoise\n7 1\n')], [[12, '134414128011481404'], [7, '1']]);
    if (process.platform !== 'win32') {
        assert.equal((await processStarts([process.pid])).size, 0, 'Windows only');
        return;
    }
    const starts = await processStarts([process.pid, 2147483000]);
    assert.ok(starts, 'a pid with no process is no failure');
    assert.match(starts.get(process.pid) ?? '', /^\d{17,}$/, 'this test is running');
    assert.equal(starts.has(2147483000), false, 'no such pid');
});
