'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function fetchJson(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for CDP endpoint: ${url}`);
}

async function cdpEvaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', (event) => reject(event.error || new Error('CDP WebSocket error')), { once: true });
  });
  try {
    return await new Promise((resolve, reject) => {
      const id = 1;
      const timer = setTimeout(() => reject(new Error('CDP evaluation timed out')), 30_000);
      ws.addEventListener('message', (event) => {
        const payload = JSON.parse(String(event.data));
        if (payload.id !== id) return;
        clearTimeout(timer);
        if (payload.error) return reject(new Error(payload.error.message || JSON.stringify(payload.error)));
        if (payload.result?.exceptionDetails) {
          return reject(new Error(payload.result.exceptionDetails.text || 'CDP evaluation threw'));
        }
        resolve(payload.result?.result?.value);
      });
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      }));
    });
  } finally {
    ws.close();
  }
}

async function main() {
  if (typeof process.getuid === 'function') {
    assert.notEqual(process.getuid(), 0, 'Smoke test must run as an unprivileged user, not root');
  }
  const binary = process.argv[2] || '/usr/bin/md-reader-rtl';
  const markdownFile = process.argv[3];
  const userDataDir = process.argv[4] || path.join(os.tmpdir(), 'md-reader-linux-smoke-profile');
  assert.ok(markdownFile && fs.existsSync(markdownFile), `Markdown fixture missing: ${markdownFile}`);
  assert.ok(fs.existsSync(binary), `Installed binary missing: ${binary}`);

  const port = await getFreePort();
  const extraArgs = process.env.MD_READER_LINUX_EXTRA_ARGS
    ? process.env.MD_READER_LINUX_EXTRA_ARGS.split(' ').filter(Boolean)
    : [];
  const childEnv = { ...process.env, MD_READER_DISABLE_UPDATE_CHECK: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(binary, [
    ...extraArgs,
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    markdownFile,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });

  try {
    let target = null;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Application exited prematurely (${child.exitCode}):\n${stderr}`);
      }
      const pages = await fetchJson(`http://127.0.0.1:${port}/json/list`, 3_000).catch(() => []);
      target = pages.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl && /^mdreader:\/\//.test(entry.url || ''));
      if (target) break;
      await sleep(200);
    }
    assert.ok(target, `Md Reader RTL window did not appear on CDP.\nstderr:\n${stderr}`);

    const report = await cdpEvaluate(target.webSocketDebuggerUrl, `(async () => {
      const wait = async (fn, label, ms = 25000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const val = fn();
          if (val) return val;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out waiting for ' + label);
      };
      const heading = await wait(() => document.querySelector('#content h1'), 'rendered heading');
      const img = await wait(() => {
        const el = document.querySelector('#content img.document-image');
        return el && el.complete && el.naturalWidth > 0 ? el : null;
      }, 'local relative image');
      const katex = await wait(() => document.querySelector('#content .katex'), 'offline KaTeX math');
      const diagram = await wait(() => {
        const el = document.querySelector('#content figure.diagram .diagram-image');
        return el && el.complete && el.naturalWidth > 0 ? el : null;
      }, 'offline Mermaid diagram', 30000);
      return {
        origin: window.location.origin,
        heading: heading.textContent.trim(),
        dir: document.getElementById('content').getAttribute('dir'),
        ltrParagraphDir: document.querySelector('#content p[dir="ltr"]')?.getAttribute('dir') || null,
        fontValue: document.getElementById('fontValue')?.textContent.trim(),
        localImgWidth: img.naturalWidth,
        hasKatex: Boolean(katex),
        diagramWidth: diagram.naturalWidth,
      };
    })()`);

    assert.equal(report.origin, 'mdreader://app');
    assert.match(report.heading, /آزمایش لینوکس/);
    assert.equal(report.dir, 'rtl');
    assert.equal(report.ltrParagraphDir, 'ltr');
    assert.equal(report.fontValue, '20', 'existing user settings.json fontSize must be preserved');
    assert.ok(report.localImgWidth > 0, 'local image must render');
    assert.equal(report.hasKatex, true, 'offline KaTeX math must render');
    assert.ok(report.diagramWidth > 0, 'offline Mermaid diagram must render');
    console.log('LINUX_SMOKE_OK:', JSON.stringify(report));
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await sleep(500);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
