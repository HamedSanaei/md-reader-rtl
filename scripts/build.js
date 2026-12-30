'use strict';
const { createHash } = require('node:crypto');
const { languages, nativeMessageKeys, localization } = require('../src/i18n');
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const dependencies = path.join(root, 'node_modules');

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function bundledPackages(builds) {
  const packages = new Set(['node_modules/katex', 'node_modules/vazirmatn']);
  for (const { metafile } of builds) {
    for (const outfile of Object.values(metafile.outputs)) {
      for (const [input, metadata] of Object.entries(outfile.inputs)) {
        if (!metadata.bytesInOutput) continue;
        const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
        if (match) packages.add(match[1]);
      }
    }
  }
  return [...packages].sort();
}

function writeNotices(builds) {
  const sections = [];
  for (const location of bundledPackages(builds)) {
    const folder = path.join(root, location);
    const { name, version, license } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
    const files = fs.readdirSync(folder);
    const notices = files.filter((file) => /^(license|licence|copying|notice|third_party_notices|ofl)([.-]|$)/i.test(file) && fs.statSync(path.join(folder, file)).isFile());
    if (!notices.length) throw new Error(`License text missing for bundled dependency ${name} ${version}`);
    sections.push(`${name} ${version}${license ? ' — ' + license : ''}\n${notices.map((file) =>
      `\n${file}\n${fs.readFileSync(path.join(folder, file), 'utf8').trim()}`).join('\n')}`);
  }
  sections.push('Dastkhat v1.220 — SIL OFL 1.1\nhttps://github.com/dastyar-io/dastkhat-font/releases/tag/v1.220\n\n' +
    fs.readFileSync(path.join(root, 'media/fonts/Dastkhat-OFL.txt'), 'utf8').trim());
  fs.writeFileSync(path.join(dist, 'THIRD_PARTY_NOTICES.txt'), sections.join('\n\n--------------------------------------------------------------------\n\n') + '\n');
}

async function build() {
  fs.mkdirSync(path.join(root, 'release'), { recursive: true });
  // Old hashed chunks must never leak into a new VSIX.
  fs.rmSync(path.join(dist, 'chunks'), { recursive: true, force: true });
  const vazirmatn = path.join(dependencies, 'vazirmatn');
  const fontDir = path.join(root, 'media', 'fonts');
  copy(path.join(vazirmatn, 'fonts', 'webfonts', 'Vazirmatn[wght].woff2'), path.join(fontDir, 'Vazirmatn-Variable.woff2'));
  copy(path.join(vazirmatn, 'OFL.txt'), path.join(fontDir, 'OFL.txt'));

  const dastkhat = fs.readFileSync(path.join(fontDir, 'Dastkhat-Variable.woff2'));
  if (createHash('sha256').update(dastkhat).digest('hex') !==
      '832df40323eedc7f242fbd47e53962d5ad4501d64571b79caa0fde9f46bd05ff') {
    throw new Error('Dastkhat v1.220 font checksum mismatch');
  }
  const native = path.join(dist, 'l10n');
  fs.mkdirSync(native, { recursive: true });
  const english = localization('en').messages;
  for (const locale of Object.keys(languages)) {
    copy(path.join(root, 'src/locales', locale + '.json'), path.join(dist, 'locales', locale + '.json'));
    const suffix = locale === 'en' ? '' : '.' + locale.toLowerCase();
    const messages = localization(locale).messages;
    const bundle = Object.fromEntries(nativeMessageKeys.map((key) => [english[key], messages[key]]));
    fs.writeFileSync(path.join(native, 'bundle.l10n' + suffix + '.json'), JSON.stringify(bundle) + '\n');
  }

  const katex = path.join(dependencies, 'katex', 'dist');
  const katexOutput = path.join(dist, 'katex');
  const css = fs.readFileSync(path.join(katex, 'katex.min.css'), 'utf8');
  fs.mkdirSync(katexOutput, { recursive: true });
  // VS Code and the print browsers support WOFF2. Remove unused format fallbacks.
  fs.writeFileSync(path.join(katexOutput, 'katex.min.css'), css.replace(/,url\([^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/g, ''));
  for (const font of fs.readdirSync(path.join(katex, 'fonts')).filter((file) => file.endsWith('.woff2'))) {
    copy(path.join(katex, 'fonts', font), path.join(katexOutput, 'fonts', font));
  }

  const common = { absWorkingDir: root, bundle: true, minify: true, metafile: true };
  const builds = await Promise.all([
    esbuild.build({
      ...common,
      entryPoints: ['src/extension.js'],
      outfile: 'dist/extension.js',
      platform: 'node',
      format: 'cjs',
      target: 'node18',
      external: ['vscode', './render'],
    }),
    esbuild.build({
      ...common,
      entryPoints: ['src/render.js'],
      outfile: 'dist/render.js',
      platform: 'node',
      format: 'cjs',
      target: 'node18',
    }),
    esbuild.build({
      ...common,
      entryPoints: ['media/diagrams.js', 'media/editor.js'],
      outdir: 'dist',
      platform: 'browser',
      format: 'esm',
      target: 'chrome120',
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
      loader: { '.woff2': 'dataurl' },
    }),
  ]);
  writeNotices(builds);
  console.log('Built extension host and offline rendering assets.');
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
