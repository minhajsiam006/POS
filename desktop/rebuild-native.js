'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const sqliteDirectory = path.join(root, 'node_modules', 'better-sqlite3');
const installer = require.resolve('prebuild-install/bin.js', { paths: [sqliteDirectory] });
const electronVersion = require('electron/package.json').version;

const result = spawnSync(process.execPath, [
  installer,
  '--runtime=electron',
  `--target=${electronVersion}`,
  '--verbose',
], {
  cwd: sqliteDirectory,
  stdio: 'inherit',
});

if (result.error) {
  console.error('Could not launch the better-sqlite3 Electron prebuild installer:', result.error.message);
  process.exitCode = 1;
} else if (result.status !== 0) {
  console.error(`No compatible better-sqlite3 Electron prebuild was installed for Electron ${electronVersion}.`);
  process.exitCode = result.status || 1;
}
