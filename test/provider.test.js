// Claude Code through Amazon Bedrock, Google Vertex AI or Microsoft Foundry: no Claude sign-in, billed by the cloud
// account (a work Mac on Bedrock, 2026-12-10, whose Accounts tab said "Not signed in").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { providerOf, envOfPanel } = require('../out/provider');
const { listAccounts } = require('../out/accounts');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the provider from Claude Code environment variables', () => {
    assert.equal(providerOf([{ CLAUDE_CODE_USE_BEDROCK: '1' }]), 'Amazon Bedrock');
    assert.equal(providerOf([{}, { CLAUDE_CODE_USE_VERTEX: 'true' }]), 'Google Vertex AI');
    assert.equal(providerOf([{}, {}, { CLAUDE_CODE_USE_FOUNDRY: '1' }]), 'Microsoft Foundry');
    assert.equal(providerOf([{ CLAUDE_CODE_USE_BEDROCK: '0' }]), null);
    assert.equal(providerOf([{}, {}, {}]), null);
    assert.equal(providerOf([null, undefined]), null);
});

test("settings.json's env decides before the panel's and VS Code's", () => {
    assert.equal(providerOf([{ CLAUDE_CODE_USE_BEDROCK: 'false' }, { CLAUDE_CODE_USE_BEDROCK: '1' }]), null);
    assert.equal(providerOf([{}, { CLAUDE_CODE_USE_BEDROCK: '1' }]), 'Amazon Bedrock');
});

test("the panel's environment variables as an object", () => {
    assert.deepEqual(envOfPanel([{ name: 'CLAUDE_CODE_USE_BEDROCK', value: '1' }, { name: 'X' }, null]), { CLAUDE_CODE_USE_BEDROCK: '1' });
    assert.deepEqual(envOfPanel(undefined), {});
});

test('an account on Bedrock is API billing with its provider, signed in or not', () => {
    const [main] = listAccounts([], null, 'Main', () => 'Amazon Bedrock');
    assert.equal(main.provider, 'Amazon Bedrock');
    assert.equal(main.billing, 'api');
    const [plain] = listAccounts([], null, 'Main');
    assert.equal(plain.provider, null);
});

test('only the values Claude Code counts as on turn a provider on', () => {
    for (const v of ['1', 'true', 'yes', 'on', 'TRUE', ' 1 ']) assert.equal(providerOf([{ CLAUDE_CODE_USE_BEDROCK: v }]), 'Amazon Bedrock', v);
    for (const v of ['0', 'false', 'disabled', 'enabled', 'y', '2']) assert.equal(providerOf([{ CLAUDE_CODE_USE_BEDROCK: v }]), null, v);
});

test("the environment's order: settings.json's env, the panel's variables, then VS Code's", () => {
    const { claudeEnvs } = require('../out/provider');
    const envs = claudeEnvs({ env: { A: 'settings' } }, [{ name: 'A', value: 'panel' }, { name: 'B', value: 'panel' }], { A: 'vscode', B: 'vscode', C: 'vscode' });
    assert.deepEqual(envs.map((e) => e.A), ['settings', 'panel', 'vscode']);
    assert.deepEqual(claudeEnvs({}, undefined, {}), [{}, {}, {}]);
    assert.deepEqual(claudeEnvs({ env: ['not', 'an object'] }, undefined, {})[0], {});
});
