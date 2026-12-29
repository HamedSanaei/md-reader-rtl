'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const esbuild = require(path.join(repoRoot, 'node_modules', 'esbuild'));

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else copyFile(src, dst);
  }
}

async function main() {
  // Always ensure shared offline assets and dist/render.js are freshly built from the single root source.
  execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'build.js')], {
    cwd: repoRoot,
    stdio: 'inherit',
  });

  const desktopDist = path.join(desktopRoot, 'dist');
  const desktopAssets = path.join(desktopRoot, 'assets');
  fs.rmSync(desktopDist, { recursive: true, force: true });
  fs.rmSync(desktopAssets, { recursive: true, force: true });
  fs.mkdirSync(desktopDist, { recursive: true });

  // Bundle the Electron main process using the root's esbuild, keeping dist/render.js lazy-loaded.
  await esbuild.build({
    absWorkingDir: repoRoot,
    entryPoints: ['desktop/main.js'],
    outfile: 'desktop/dist/main.js',
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron', './render'],
  });

  // Reuse the exact shared bundles, fonts, CSS, and notices without source duplication.
  copyDir(path.join(repoRoot, 'dist', 'locales'), path.join(desktopDist, 'locales'));
  copyFile(path.join(repoRoot, 'dist', 'render.js'), path.join(desktopDist, 'render.js'));
  copyFile(path.join(repoRoot, 'dist', 'diagrams.js'), path.join(desktopAssets, 'dist', 'diagrams.js'));
  copyFile(path.join(repoRoot, 'dist', 'editor.js'), path.join(desktopAssets, 'dist', 'editor.js'));
  copyDir(path.join(repoRoot, 'dist', 'chunks'), path.join(desktopAssets, 'dist', 'chunks'));
  copyDir(path.join(repoRoot, 'dist', 'katex'), path.join(desktopAssets, 'dist', 'katex'));
  copyFile(path.join(repoRoot, 'dist', 'THIRD_PARTY_NOTICES.txt'), path.join(desktopAssets, 'dist', 'THIRD_PARTY_NOTICES.txt'));

  for (const file of ['viewer.css', 'viewer.js', 'navigation.js', 'icon.png']) {
    copyFile(path.join(repoRoot, 'media', file), path.join(desktopAssets, 'media', file));
  }
  copyDir(path.join(repoRoot, 'media', 'fonts'), path.join(desktopAssets, 'media', 'fonts'));

  copyFile(path.join(repoRoot, 'LICENSE'), path.join(desktopRoot, 'LICENSE'));
  copyFile(path.join(repoRoot, 'NOTICE.md'), path.join(desktopRoot, 'NOTICE.md'));

  console.log('Prepared desktop Electron bundle and shared offline assets.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
