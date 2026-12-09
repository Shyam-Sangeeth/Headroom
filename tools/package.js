// npm run package: builds release/headroom-<version>.vsix and removes any older .vsix there, so the folder holds
// only the latest package. Each released version stays downloadable from its GitHub release.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'release');
const { version } = require(path.join(root, 'package.json'));
const file = path.join(dir, `headroom-${version}.vsix`);

fs.mkdirSync(dir, { recursive: true });
const vsce = path.join(root, 'node_modules', '@vscode', 'vsce', 'vsce');
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '-o', file], { cwd: root, stdio: 'inherit' });

for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.vsix') && path.join(dir, name) !== file) {
        fs.rmSync(path.join(dir, name));
        console.log(`Removed the older ${name}`);
    }
}
