const fs = require('node:fs');
const cp = require('node:child_process');
const path = require('node:path');
const manifest = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
const files = [manifest.background.service_worker, manifest.side_panel.default_path, ...manifest.content_scripts.flatMap((entry) => entry.js)];
for (const file of files) {
  if (!fs.existsSync(path.join('extension', file))) throw new Error(`Missing ${file}`);
}
for (const file of fs.readdirSync('extension').filter((file) => file.endsWith('.js'))) {
  cp.execFileSync(process.execPath, ['--check', path.join('extension', file)], { stdio: 'inherit' });
}
console.log('Manifest resources and JavaScript syntax checked.');
