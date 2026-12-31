'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const directory = process.env.OPENAPPLE_DATA_DIR || path.join(os.homedir(), '.openapple');
const runtimePython = path.join(
  directory,
  'runtime',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);

function pythonBinary() {
  if (process.env.OPENAPPLE_PYTHON) return process.env.OPENAPPLE_PYTHON;
  if (fs.existsSync(runtimePython)) return runtimePython;
  return process.platform === 'win32' ? 'python' : 'python3';
}
function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });
}
function bootstrap() {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(runtimePython)) {
    let python = pythonBinary();
    if (process.platform === 'win32' && !process.env.OPENAPPLE_PYTHON) {
      try {
        execFileSync(python, ['--version'], { stdio: 'ignore' });
      } catch {
        python = 'py';
      }
    }
    run(python, ['-c', 'import sys; assert sys.version_info >= (3,10), "Python 3.10+ required"']);
    run(python, ['-m', 'venv', path.join(directory, 'runtime')]);
  }
  // pip builds inside its source tree, which is read-only after a root-owned global npm install.
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'openapple-setup-'));
  try {
    for (const name of ['pyproject.toml', 'README.md', 'LICENSE'])
      fs.copyFileSync(path.join(root, name), path.join(source, name));
    fs.mkdirSync(path.join(source, 'openapple'));
    for (const name of fs.readdirSync(path.join(root, 'openapple')))
      if (name.endsWith('.py'))
        fs.copyFileSync(path.join(root, 'openapple', name), path.join(source, 'openapple', name));
    console.log('Installing the OpenApple Python backend...');
    run(runtimePython, [
      '-m',
      'pip',
      'install',
      '--quiet',
      '--disable-pip-version-check',
      // Some dependencies no longer publish ready-made files for Intel Macs in their latest release.
      '--prefer-binary',
      '--upgrade',
      source,
    ]);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
  }
  rememberDesktop();
  return runtimePython;
}
function rememberDesktop() {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `desktop-${process.pid}.tmp`);
  fs.writeFileSync(temporary, JSON.stringify({ root }), { mode: 0o600 });
  fs.renameSync(temporary, path.join(directory, 'desktop.json'));
}
// Downloads Electron on first use.
function electronBinary() {
  if (process.platform === 'win32') {
    // Electron's unpacker needs vcruntime140.dll, which a clean Windows lacks. Every Python
    // installation carries a copy next to python.exe, so let the unpacker find that one.
    try {
      const config = fs.readFileSync(path.join(directory, 'runtime', 'pyvenv.cfg'), 'utf8');
      const home = config.match(/^home\s*=\s*(.+?)\s*$/m)?.[1];
      if (home) process.env.PATH = `${process.env.PATH};${home}`;
    } catch {}
  }
  try {
    const electron = require('electron');
    if (typeof electron === 'string') return electron;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') {
      const target = path.join(root, '..', '..', 'electron');
      const folder = fs.existsSync(target) ? target : path.join(root, 'node_modules', 'electron');
      try {
        fs.accessSync(folder, fs.constants.W_OK);
      } catch {
        throw new Error(
          `The desktop app cannot be unpacked because ${folder} belongs to another user. Run once: sudo node "${path.join(folder, 'install.js')}"`,
        );
      }
      throw new Error(
        'The desktop app could not be downloaded or unpacked. Check your connection and run openapple again.' +
          (process.platform === 'win32'
            ? ' If it keeps failing, install the Microsoft Visual C++ Redistributable.'
            : ''),
      );
    }
  }
  throw new Error('Electron is missing; reinstall with npm install -g @lordnimnim/openapple');
}
module.exports = { electronBinary, runtimePython, pythonBinary, bootstrap, rememberDesktop, root };
