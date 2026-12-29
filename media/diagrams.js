'use strict';

const {
  DIAGRAM_IMAGE_PREFIX, MAX_DIAGRAM_IMAGE_LENGTH, buildMermaidConfig, parseDiagramSource,
} = require('../src/diagram-policy');
const { sanitizeSvg } = require('./diagram-svg');
const vazirmatn = require('vazirmatn/fonts/webfonts/Vazirmatn[wght].woff2');

const previews = new WeakMap();
const cache = new Map();
const ARABIC = /\p{Script=Arabic}/u;
const DEFAULT_FONT = 'Vazirmatn, Tahoma, Arial, sans-serif';
const SVG_CACHE_SIZE = 8_000_000;
let cacheSize = 0;
let nextId = 0;
let mermaidImport;
let queue = Promise.resolve();

function getAppearance(appearance) {
  const classes = document.body.classList;
  if (classes.contains('vscode-high-contrast-light')) return 'light';
  if (classes.contains('vscode-high-contrast')) return 'dark';
  return appearance && appearance !== 'auto' ? appearance
    : (classes.contains('vscode-dark') || classes.contains('system-dark') ? 'dark' : 'light');
}

function getFont(root) {
  const family = getComputedStyle(root).fontFamily;
  // Only a CSS font family list may be passed to Mermaid's generated styles.
  return family && !/[\\<>{};\r\n]/.test(family) ? family : DEFAULT_FONT;
}

function encodeSvg(svg) {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 16_384));
  }
  return DIAGRAM_IMAGE_PREFIX + btoa(binary);
}

async function generate(body, mermaidConfig) {
  mermaidImport ||= import('mermaid').then((module) => module.default);
  const mermaid = await mermaidImport;
  const fontUrl = ARABIC.test(body) ? vazirmatn : null;
  if (fontUrl) await document.fonts.load('400 16px Vazirmatn');

  // Re-initialize from a fresh trusted configuration per render so diagram settings never leak.
  mermaid.initialize(mermaidConfig);

  const stage = document.createElement('div');
  stage.dir = 'ltr';
  stage.setAttribute('aria-hidden', 'true');
  Object.assign(stage.style, {
    position: 'fixed', insetInlineStart: '-100000px', top: '0', width: '1000px', pointerEvents: 'none',
  });
  document.body.appendChild(stage);
  try {
    const { svg } = await mermaid.render('mdreader-svg-' + (++nextId), body, stage);
    const sanitized = sanitizeSvg(svg, fontUrl);
    const payload = encodeSvg(sanitized.svg);
    if (payload.length > MAX_DIAGRAM_IMAGE_LENGTH) return { error: 'This diagram exceeds the SVG output size limit.' };
    return { payload, title: sanitized.title, description: sanitized.description };
  } finally {
    stage.remove();
  }
}

function withWarning(result, parsed) {
  return parsed.warning && result.payload ? { ...result, warning: parsed.warning, ignored: parsed.ignored } : { ...result };
}

function cached(source, appearance, fontFamily) {
  const parsed = parseDiagramSource(source);
  if (parsed.error) return Promise.resolve({ error: parsed.error });
  const mermaidConfig = buildMermaidConfig(parsed.config, appearance, fontFamily);
  const key = JSON.stringify([appearance, fontFamily, mermaidConfig, parsed.source]);
  if (cache.has(key)) {
    const entry = cache.get(key);
    cache.delete(key);
    cache.set(key, entry);
    return entry.result.then((result) => withWarning(result, parsed));
  }

  const entry = { size: key.length, result: null };
  entry.result = queue
    .then(() => generate(parsed.source, mermaidConfig))
    .catch(() => ({ error: 'Could not render this Mermaid diagram. Check its syntax and diagram type.' }))
    .then((result) => {
      if (cache.get(key) !== entry) return result;
      const length = result.payload?.length || 0;
      entry.size += length;
      cacheSize += length;
      while (cache.size > 32 || cacheSize > SVG_CACHE_SIZE) {
        const oldest = cache.keys().next().value;
        cacheSize -= cache.get(oldest).size;
        cache.delete(oldest);
      }
      return result;
    });
  cache.set(key, entry);
  cacheSize += entry.size;
  queue = entry.result;
  return entry.result.then((result) => withWarning(result, parsed));
}

function renderFigure(root, state, figure) {
  state.observer?.unobserve(figure);
  const source = figure.querySelector('.diagram-source');
  if (!source || !root.contains(figure)) return;
  figure.setAttribute('aria-busy', 'true');
  cached(source.textContent, state.appearance, state.fontFamily).then((result) => {
    if (previews.get(root) !== state || !root.contains(figure)) return;
    figure.removeAttribute('aria-busy');
    if (!result.payload) {
      const feedback = document.createElement('figcaption');
      feedback.className = 'diagram-feedback';
      feedback.textContent = state.messages && document.documentElement.lang !== 'en' ?
        (result.error === 'This diagram exceeds the SVG output size limit.' ? state.messages.diagramLarge : state.messages.diagramInvalid) :
        result.error;
      figure.appendChild(feedback);
      return;
    }

    const image = document.createElement('img');
    image.className = 'diagram-image';
    image.alt = result.title === 'Mermaid diagram' ? state.messages?.diagram || result.title : result.title;
    if (result.description) image.setAttribute('aria-description', result.description);
    image.src = result.payload;
    source.hidden = true;
    figure.appendChild(image);

    const exportLink = document.createElement('a');
    exportLink.className = 'diagram-export';
    exportLink.href = result.payload;
    exportLink.download = 'diagram-' + (state.indexes.get(figure) + 1) + '.svg';
    exportLink.textContent = state.messages?.saveSvg || 'Save SVG';
    exportLink.addEventListener('click', (event) => event.stopPropagation());
    figure.appendChild(exportLink);

    if (result.warning) {
      const warning = document.createElement('figcaption');
      warning.className = 'diagram-warning';
      warning.setAttribute('role', 'note');
      warning.textContent = state.messages && document.documentElement.lang !== 'en' ?
        state.messages.diagramNotice + ' (' + result.ignored.join(', ') + ')' : result.warning;
      figure.appendChild(warning);
    }
  });
}

function refresh(root, options = {}) {
  const figures = [...root.querySelectorAll('figure.diagram')];
  const appearance = getAppearance(options.appearance);
  const fontFamily = getFont(root);
  // The standalone SVG embeds Vazirmatn only. Keep matching preview metrics for the default face.
  const printFont = options.fontPreset && options.fontPreset !== 'vazirmatn' ? DEFAULT_FONT : fontFamily;
  const previous = previews.get(root);
  if (previous?.appearance === appearance && previous.fontFamily === fontFamily && previous.messages === options.messages &&
      previous.printFont === printFont &&
      previous.figures.length === figures.length && previous.figures.every((figure, i) => figure === figures[i])) return;
  previous?.observer?.disconnect();
  const state = { figures, appearance, fontFamily, messages: options.messages, printFont, indexes: new Map() };
  previews.set(root, state);
  if ('IntersectionObserver' in window) {
    state.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && previews.get(root) === state) renderFigure(root, state, entry.target);
      }
    }, { rootMargin: '400px 0px' });
  }

  figures.forEach((figure, index) => {
    const source = figure.querySelector('.diagram-source');
    if (!source) return;
    state.indexes.set(figure, index);
    figure.removeAttribute('aria-busy');
    figure.querySelectorAll('.diagram-image, .diagram-feedback, .diagram-warning, .diagram-export').forEach((element) => element.remove());
    source.hidden = false;
    if (state.observer) state.observer.observe(figure);
    else renderFigure(root, state, figure);
  });
}

async function exportAll(root) {
  const state = previews.get(root);
  const results = [];
  if (!state) return results;
  const sources = state.figures.map((figure) => figure.querySelector('.diagram-source')?.textContent);
  for (const [index, source] of sources.entries()) {
    if (!source) continue;
    const result = await cached(source, 'light', state.printFont);
    if (previews.get(root) !== state) return null;
    if (result.payload) results.push({ index, payload: result.payload });
  }
  return results;
}

window.MdReaderDiagrams = { refresh, exportAll };
