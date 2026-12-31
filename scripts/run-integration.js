'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } = require('@vscode/test-electron');

const root = path.join(__dirname, '..');
const packaged = process.argv.includes('--packaged');

function getPort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function cli(vscodeExecutablePath, profile, args) {
  const [exe, ...base] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath, { reuseMachineInstall: true });
  const parameters = [...base, ...profile, ...args];
  if (process.platform === 'win32' && /\.cmd$/i.test(exe)) {
    // The .cmd shim is trusted. Use cmd's conventional wrapping for paths with spaces.
    const quoted = [exe, ...parameters].map((arg) => '"' + arg + '"').join(' ');
    return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + quoted + '"'], {
      windowsVerbatimArguments: true, encoding: 'utf8', timeout: 60_000,
    });
  }
  return execFileSync(exe, parameters, { encoding: 'utf8', timeout: 60_000 });
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-test-'));
  const profile = ['--user-data-dir=' + path.join(directory, 'data'), '--extensions-dir=' + path.join(directory, 'extensions')];
  const workspace = path.join(directory, 'workspace');
  const user = path.join(directory, 'data', 'User');
  fs.mkdirSync(user, { recursive: true });
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.autoCheckUpdates': false,
    'extensions.autoUpdate': false,
    'hitMdViewer.openByDefault': false,
    'workbench.startupEditor': 'none',
    'workbench.activityBar.location': 'hidden',
    'workbench.statusBar.visible': false,
    'window.commandCenter': false,
    'window.zoomLevel': 0,
  }));

  try {
    const program = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe');
    const vscodeExecutablePath = process.env.MD_READER_VSCODE || (
      !process.env.CI && !process.env.MD_READER_VSCODE_VERSION && program && fs.existsSync(program) ? program : await downloadAndUnzipVSCode({
        version: process.env.MD_READER_VSCODE_VERSION || 'stable',
      })
    );
    if (packaged) {
      const vsix = process.env.MD_READER_VSIX || path.join(root, 'release', 'md-reader-rtl-hs.vsix');
      console.log(cli(vscodeExecutablePath, profile, ['--install-extension', vsix]));
      if (process.env.MD_READER_UPSTREAM_VSIX) {
        console.log(cli(vscodeExecutablePath, profile, ['--install-extension', process.env.MD_READER_UPSTREAM_VSIX]));
      }
      console.log(cli(vscodeExecutablePath, profile, ['--list-extensions', '--show-versions']));
    }
    const harness = path.join(directory, 'harness');
    fs.mkdirSync(harness);
    fs.writeFileSync(path.join(harness, 'package.json'), JSON.stringify({
      name: 'md-reader-integration-harness', version: '0.0.1', publisher: 'local', engines: { vscode: '^1.90.0' },
    }));
    const port = await getPort();
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: packaged ? harness : root,
      extensionTestsPath: path.join(root, 'test', 'integration', 'index.js'),
      extensionTestsEnv: {
        MD_READER_TEST_WORKSPACE: workspace,
        MD_READER_TEST_CDP_PORT: String(port),
        MD_READER_TEST_PACKAGED: packaged ? '1' : '',
        MD_READER_DISABLE_UPDATE_CHECK: '1',
        ELECTRON_RUN_AS_NODE: undefined,
      },
      launchArgs: [workspace, ...profile, '--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1', '--disable-telemetry'],
    });
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch (error) {
      console.warn('Test profile cleanup failed:', error.message);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
