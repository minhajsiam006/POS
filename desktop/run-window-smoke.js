'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-electron-window-smoke-'));
const preserveUserData = process.env.POS_ELECTRON_SMOKE_PRESERVE_USER_DATA === '1';
const packagedExecutable = process.argv[2];
const electronExecutable = packagedExecutable
  ? path.resolve(packagedExecutable)
  : require('electron');
const argumentsList = packagedExecutable ? ['--smoke-test'] : ['.', '--smoke-test'];
const result = spawnSync(electronExecutable, argumentsList, {
  env: { ...process.env, POS_ELECTRON_SMOKE_USER_DATA: userDataPath },
  stdio: 'inherit',
});

if (result.error) {
  console.error('Could not launch Electron smoke test:', result.error.message);
  process.exitCode = 1;
} else if (result.status !== 0) {
  process.exitCode = result.status || 1;
}

if (preserveUserData) {
  console.log(`Preserved Electron smoke-test data directory: ${userDataPath}`);
} else {
  try {
    fs.rmSync(userDataPath, { recursive: true, force: true });
  } catch (error) {
    console.error('Could not remove the isolated Electron smoke-test data directory:', error.message);
    process.exitCode = 1;
  }
}
