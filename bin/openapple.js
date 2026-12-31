#!/usr/bin/env node
'use strict';
const { spawn } = require('node:child_process');
const {
  electronBinary,
  runtimePython,
  pythonBinary,
  bootstrap,
  rememberDesktop,
  root,
} = require('../desktop/runtime.cjs');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log(require('../package.json').version);
  return;
}
if (args[0] === '--help' || args[0] === '-h') {
  console.log(
    'OpenApple — human-reviewed rewards\n\nUsage: openapple [setup|install|uninstall|feed|status|doctor|overlay|gui|button|serve] [options]\n\nRun openapple setup [all|claude|agy|codex|gemini] to install the Python backend.\nUse openapple COMMAND --help for command options after setup.',
  );
  return;
}
const desktopArgs = new Set(['--tray-only', '--daemon']);
const command = args[0];

try {
  if (args.length && !desktopArgs.has(command)) {
    const settingUp = command === 'setup' && !args.includes('--dry-run');
    if (
      !settingUp &&
      !process.env.OPENAPPLE_PYTHON &&
      !require('node:fs').existsSync(runtimePython)
    )
      throw new Error('Python backend not installed yet. Run: openapple setup');
    const python = settingUp ? bootstrap() : pythonBinary();
    // Fetch Electron now, visibly, instead of during an agent's first petition.
    if (settingUp) {
      try {
        electronBinary();
      } catch (error) {
        console.error(`OpenApple: ${error.message}`);
      }
    }
    const child = spawn(python, ['-m', 'openapple.cli', ...args], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, OPENAPPLE_DESKTOP_DIR: root },
    });
    child.on('error', (error) => {
      console.error(`OpenApple: ${error.message}. Run openapple setup first.`);
      process.exitCode = 1;
    });
    child.on('exit', (code, signal) => {
      process.exitCode = signal ? 1 : (code ?? 1);
      if (settingUp && process.exitCode === 0)
        console.log('\nSetup complete. Restart your agent, then run: openapple');
    });
  } else {
    rememberDesktop();
    const electron = electronBinary();
    // Keep the launcher alive so startup failure has an observable exit status.
    // Never with windowsHide: Windows would also hide the first message box the desktop shows.
    const child = spawn(electron, [root, ...args], { stdio: 'inherit' });
    child.on('error', (error) => {
      console.error(`OpenApple: ${error.message}`);
      process.exitCode = 1;
    });
    child.on('exit', (code, signal) => {
      process.exitCode = signal ? 1 : (code ?? 1);
    });
  }
} catch (error) {
  console.error(`OpenApple: ${error.message}`);
  process.exitCode = 1;
}
