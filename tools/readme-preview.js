// Renders README.md to a local HTML page with the screenshots in place, to check the layout before packaging.
// Nothing is sent anywhere. markdown-it comes with the dev dependencies (through @vscode/vsce).
// Usage: node tools/readme-preview.js [out.html]   (default: readme-preview.html in the system's temp folder)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const md = require('markdown-it')({ html: true });

const root = path.join(__dirname, '..');
const out = process.argv[2] || path.join(os.tmpdir(), 'readme-preview.html');
const base = pathToFileURL(root).href + '/';
// Relative image paths point at the repository folder, as the package step points them at GitHub.
const body = md.render(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).replace(/(src|href)="(?![a-z]+:|#)([^"]+)"/g, (_, attr, rel) => `${attr}="${base}${rel}"`);
fs.writeFileSync(
    out,
    `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>README preview</title></head>
<body style="max-width:880px;margin:24px auto;padding:0 16px;font:15px/1.5 'Segoe UI',sans-serif;color:#1f2328">${body}</body></html>`,
);
console.log(out);
