'use strict';

const MarkdownIt = require('markdown-it');
const taskLists = require('markdown-it-task-lists');
const direction = require('./direction');
const math = require('./math');
const extendedMarkdown = require('./extended-markdown');
const { classifyLink, isRasterPath, MODES } = require('./policy');

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const LABEL_TEXT = new Set(['text', 'code_inline', 'math_inline']);

function inlineText(tokens) {
  let label = '';
  for (const token of tokens || []) {
    if (LABEL_TEXT.has(token.type)) label += token.content;
    else if (token.type === 'image') label += inlineText(token.children);
    else if (token.type === 'softbreak' || token.type === 'hardbreak') label += ' ';
  }
  return label.trim();
}

function slugify(text) {
  return text.trim().normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

function headingIds(state) {
  const seen = new Set();
  const nextSuffix = new Map();
  state.env.headings = [];
  state.tokens.forEach((token, i) => {
    if (token.type !== 'heading_open') return;
    const text = inlineText(state.tokens[i + 1].children);
    const base = slugify(text) || 'section';
    let id = base;
    if (seen.has(id)) {
      let suffix = nextSuffix.get(base) || 1;
      do {
        id = `${base}-${suffix}`;
        suffix++;
      } while (seen.has(id));
      nextSuffix.set(base, suffix);
    }
    seen.add(id);
    token.attrSet('id', id);
    state.env.headings.push({ id, text, level: Number(token.tag.slice(1)) });
  });
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
md.validateLink = (href) => !!classifyLink(href);
md.use(taskLists, { enabled: false });
md.use(extendedMarkdown);
md.use(math);
md.use(direction);
md.core.ruler.push('heading_ids', headingIds);

md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  const href = token.attrGet('href');
  const kind = classifyLink(href);
  if (kind === 'external' || kind === 'relative') env.links.add(href);
  else if (!kind && token.attrIndex('href') >= 0) token.attrs.splice(token.attrIndex('href'), 1);
  return renderer.renderToken(tokens, i, options);
};

md.renderer.rules.image = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  const source = token.attrGet('src');
  const description = inlineText(token.children);
  const src = isRasterPath(source) && (env.resolveImage ? env.resolveImage(source) : source);
  if (!src) {
    const label = md.utils.escapeHtml(description ? `Image unavailable: ${description}` : 'Image unavailable');
    return `<span class="missing-image" role="img" aria-label="${label}">${label}</span>`;
  }
  token.attrSet('alt', description);
  token.attrSet('src', src);
  token.attrSet('class', 'document-image');
  return renderer.renderToken(tokens, i, options);
};

/** @param {string} text @param {{mode?: 'auto'|'rtl'|'ltr', resolveImage?: (src: string) => string|null}} options */
function render(text, options = {}) {
  const mode = MODES.includes(options.mode) ? options.mode : 'auto';
  let source = text.replace(/^\uFEFF/, '');
  let prefix = '';
  const fm = FRONTMATTER.exec(source);
  if (fm) {
    source = source.slice(fm[0].length);
    prefix = `<details class="frontmatter" dir="ltr"><summary>Frontmatter</summary><pre><code>${md.utils.escapeHtml(fm[1])}</code></pre></details>`;
  }

  const env = { mode, resolveImage: options.resolveImage, links: new Set() };
  const html = md.render(source, env);
  return {
    html: prefix + html,
    dir: mode === 'auto' ? env.docDir : mode,
    headings: env.headings,
    links: [...env.links],
  };
}

module.exports = { render, slugify };
