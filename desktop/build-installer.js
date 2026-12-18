'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const stage = path.join(
  os.tmpdir(),
  `pos-electron-build-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
);
const builderCli = require.resolve('electron-builder/cli.js');
const result = spawnSync(process.execPath, [
  builderCli,
  '--win',
  'nsis',
  '--x64',
  `--config.directories.output=${stage}`,
], {
  cwd: root,
  stdio: 'inherit',
});

try {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`electron-builder exited with status ${result.status}`);
  const packagedSmoke = spawnSync(process.execPath, [
    path.join(root, 'desktop', 'run-window-smoke.js'),
    path.join(stage, 'win-unpacked', 'POS.exe'),
  ], {
    cwd: root,
    stdio: 'inherit',
  });
  if (packagedSmoke.error) throw packagedSmoke.error;
  if (packagedSmoke.status !== 0) {
    throw new Error(`Packaged Electron smoke test exited with status ${packagedSmoke.status}`);
  }
  const installer = path.join(stage, 'POS-Setup-x64.exe');
  if (!fs.existsSync(installer)) throw new Error(`Installer artifact was not created: ${installer}`);
  const outputDirectory = path.join(root, 'dist');
  fs.mkdirSync(outputDirectory, { recursive: true });
  const output = path.join(outputDirectory, 'POS-Setup-x64.exe');
  fs.copyFileSync(installer, output);
  console.log(`Windows installer created: ${output}`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
