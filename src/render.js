'use strict';

const MarkdownIt = require('markdown-it');
const taskLists = require('markdown-it-task-lists');
const direction = require('./direction');
const math = require('./math');
const extendedMarkdown = require('./extended-markdown');
const { classifyLink, isRasterPath, isMarkdown, splitLink, MODES } = require('./policy');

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
    const prefix = env.messages?.unavailableImage || 'Image unavailable';
    const label = md.utils.escapeHtml(description ? prefix + ': ' + description : prefix);
    return `<span class="missing-image" data-image-alt="${md.utils.escapeHtml(description)}" role="img" aria-label="${label}">${label}</span>`;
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
    prefix = `<details class="frontmatter" dir="ltr"><summary data-text="frontmatter">${md.utils.escapeHtml(options.messages?.frontmatter || 'Frontmatter')}</summary><pre><code>${md.utils.escapeHtml(fm[1])}</code></pre></details>`;
  }

  const env = { mode, messages: options.messages, resolveImage: options.resolveImage, links: new Set() };
  const html = md.render(source, env);
  return {
    html: prefix + html,
    dir: mode === 'auto' ? env.docDir : mode,
    headings: env.headings,
    links: [...env.links],
  };
}

// Tokenize only on tree expansion; nested link labels are plain text, never HTML.
function markdownLinks(text) {
  const body = text.replace(/^\uFEFF/, '').replace(FRONTMATTER, '');
  const result = [];
  for (const token of md.parse(body, { mode: 'auto' })) {
    const children = token.children || [];
    for (let i = 0; i < children.length; i++) {
      if (children[i].type !== 'link_open') continue;
      const href = children[i].attrGet('href');
      if (classifyLink(href) !== 'relative' || !isMarkdown(splitLink(href).file)) continue;
      const start = i + 1;
      while (i + 1 < children.length && children[i + 1].type !== 'link_close') i++;
      result.push({ href, label: inlineText(children.slice(start, i + 1)).slice(0, 250) });
      if (result.length >= 900) return result;
    }
  }
  return result;
}

module.exports = { render, slugify, markdownLinks };
