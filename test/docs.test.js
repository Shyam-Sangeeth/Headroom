const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// A new setting or command must be in the README too: settings by name in backticks (`headroom.billing`), commands
// as the command palette shows them, in bold (**Headroom: Rescan Sessions**).
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');

// contributes.configuration may be one object or an array of objects.
const configuration = Array.isArray(packageJson.contributes.configuration)
    ? packageJson.contributes.configuration
    : [packageJson.contributes.configuration];
const settingNames = configuration.map((config) => Object.keys((config && config.properties) || {})).flat();

test('the README documents every setting', () => {
    const missing = settingNames.filter((name) => !readme.includes('`' + name + '`'));
    assert.ok(missing.length === 0, 'settings not in the README: ' + missing.join(', '));
});

test('the README documents every command', () => {
    const missing = (packageJson.contributes.commands || [])
        .map((cmd) => '**' + (cmd.category ? cmd.category + ': ' : '') + cmd.title + '**')
        .filter((shown) => !readme.includes(shown));
    assert.ok(missing.length === 0, 'commands not in the README: ' + missing.join(', '));
});
