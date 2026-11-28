'use strict';

const LETTERS = /\p{L}+/gu;
const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{1ee00}-\u{1eeff}]/u;
const RTL_SHARE = 0.3;
const CONTAINERS = new Set([
  'blockquote', 'ul', 'ol', 'li', 'p', 'table', 'th', 'td', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);
const LISTS = new Set(['ul', 'ol']);
const TECHNICAL_RUN = /(?<![\p{L}\p{N}_])\/?[A-Za-z0-9_]+(?:[./\\:-][A-Za-z0-9_]+)+(?:\([A-Za-z0-9_., \t-]{0,32}\))?(?![\p{L}\p{N}_])/gu;
const URL_LABEL = /^(?:https?:\/\/\S+|mailto:\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/i;

function addLetters(text, totals) {
  for (const run of text.matchAll(LETTERS)) {
    if (!RTL_LETTER.test(run[0])) {
      totals.ltr += [...run[0]].length;
      continue;
    }
    for (const letter of run[0]) {
      if (RTL_LETTER.test(letter)) totals.rtl++;
      else totals.ltr++;
    }
  }
}

function directionOf({ rtl, ltr }) {
  if (rtl + ltr === 0) return null;
  return rtl / (rtl + ltr) >= RTL_SHARE ? 'rtl' : 'ltr';
}

function countInline(children, totals) {
  let ignoreLabel = false;
  children.forEach((child, i) => {
    if (child.type === 'link_open') {
      const label = children[i + 1];
      ignoreLabel = child.markup === 'autolink' || child.markup === 'linkify' ||
        (label?.type === 'text' && children[i + 2]?.type === 'link_close' && URL_LABEL.test(label.content));
      if (ignoreLabel) child.attrSet('dir', 'ltr');
    } else if (child.type === 'link_close') {
      ignoreLabel = false;
    } else if (child.type === 'text') {
      if (ignoreLabel) child.bidiLinkLabel = true;
      else {
        // Paths and version strings should not override the direction of surrounding prose.
        addLetters(child.content.replace(TECHNICAL_RUN, ''), totals);
      }
    }
  });
}

function directions(state) {
  const root = { rtl: 0, ltr: 0 };
  const stack = [root];
  const blocks = [];
  const document = { rtl: 0, ltr: 0 };

  for (const token of state.tokens) {
    if (token.nesting === 1) {
      const block = { token, parent: stack.at(-1), rtl: 0, ltr: 0 };
      stack.push(block);
      blocks.push(block);
    } else if (token.type === 'inline') {
      const totals = { rtl: 0, ltr: 0 };
      countInline(token.children || [], totals);
      const block = stack.at(-1);
      block.rtl += totals.rtl;
      block.ltr += totals.ltr;
      document.rtl += totals.rtl;
      document.ltr += totals.ltr;
    } else if (token.nesting === -1 && stack.length > 1) {
      const block = stack.pop();
      if (block.token.tag === 'thead' && block.parent.token?.tag === 'table') {
        block.parent.headerDirection = directionOf(block);
      }
      // A nested list determines its own direction without moving its parent's markers.
      if (!LISTS.has(block.token.tag)) {
        block.parent.rtl += block.rtl;
        block.parent.ltr += block.ltr;
      }
    }
  }

  state.env.docDir = directionOf(document) || 'ltr';
  if (state.env.mode !== 'auto') return;

  for (const block of blocks) {
    const { token, parent } = block;
    const inherited = parent.direction;
    const dir = CONTAINERS.has(token.tag) ? block.headerDirection || directionOf(block) : null;
    // Tight lists suppress paragraph markup. The list item itself receives its direction.
    if (!token.hidden && dir && dir !== inherited) token.attrSet('dir', dir);
    block.direction = (!token.hidden && dir) || inherited;
  }
}

module.exports = function direction(md) {
  md.core.ruler.push('bidi_directions', directions);
  const escape = md.utils.escapeHtml;
  const renderInlineCode = md.renderer.rules.code_inline;
  md.renderer.rules.code_inline = (...args) => `<bdi dir="ltr">${renderInlineCode(...args)}</bdi>`;
  md.renderer.rules.text = (tokens, i) => {
    const token = tokens[i];
    const source = token.content;
    if (token.bidiLinkLabel) return escape(source);
    let rendered = '';
    let start = 0;
    for (const match of source.matchAll(TECHNICAL_RUN)) {
      rendered += `${escape(source.slice(start, match.index))}<bdi dir="ltr">${escape(match[0])}</bdi>`;
      start = match.index + match[0].length;
    }
    return rendered + escape(source.slice(start));
  };
};
