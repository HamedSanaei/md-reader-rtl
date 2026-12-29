'use strict';

const katex = require('katex');

const MAX_SOURCE = 8192;
const MAX_BLOCK_LINES = 128;

function inlineMath(state, silent) {
  const { src, pos, posMax } = state;
  const dollars = src[pos] === '$';
  if (!dollars && !src.startsWith('\\(', pos)) return false;
  const start = pos + (dollars ? 1 : 2);
  if (dollars && (src[pos - 1] === '$' || /[\s$]/u.test(src[start] || ' '))) return false;

  const close = dollars ? '$' : '\\)';
  const stop = Math.min(posMax - close.length, start + MAX_SOURCE);
  // Look for the first unescaped closing delimiter on this line.
  for (let end = start; end <= stop && src[end] !== '\n'; end++) {
    if (src.startsWith(close, end)) {
      const content = src.slice(start, end);
      if (!content.trim() || (dollars && /\s$/u.test(content)) || (dollars && /[\d$]/.test(src[end + 1] || ''))) {
        return false;
      }
      if (!silent) state.push('math_inline', '', 0).content = content;
      state.pos = end + close.length;
      return true;
    }
    // A second opening delimiter starts a new expression. Avoid rescanning a long
    // series of unmatched openings for every prefix.
    if (!dollars && src.startsWith('\\(', end)) return false;
    if (src[end] === '\\' && (src[end + 1] === '\\' || src[end + 1] === '$')) end++;
  }
  return false;
}

function displayMath(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const lineText = (line) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trimEnd();
  const first = lineText(startLine);
  const close = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\]' : null;
  if (!close) return false;

  const rest = first.slice(2).trim();
  let end = startLine;
  let content;
  if (rest) {
    if (!rest.endsWith(close)) return false;
    content = rest.slice(0, -close.length);
  } else {
    const limit = Math.min(endLine, startLine + MAX_BLOCK_LINES);
    for (end = startLine + 1; end < limit; end++) {
      if (!state.isEmpty(end) && state.sCount[end] < state.blkIndent) return false;
      if (lineText(end) === close) break;
    }
    if (end === limit) return false;
    content = state.getLines(startLine + 1, end, state.blkIndent, false);
  }
  if (content.length > MAX_SOURCE || !content.trim()) return false;
  if (silent) return true;
  const token = state.push('math_display', '', 0);
  token.block = true;
  token.content = content;
  token.map = [startLine, end + 1];
  state.line = end + 1;
  return true;
}

module.exports = function math(md) {
  const escape = md.utils.escapeHtml;
  // Equations often repeat across tables and examples. Scope the cache to a single render.
  function cachedMath(content, displayMode, env) {
    const cache = env.mathCache ??= new Map();
    const key = (displayMode ? 'D' : 'I') + content;
    if (cache.has(key)) return cache.get(key);
    const rendered = renderMath(content, displayMode);
    if (cache.size < 128 && rendered.length <= 16_384) cache.set(key, rendered);
    return rendered;
  }
  function renderMath(content, displayMode) {
    const element = displayMode ? 'div' : 'span';
    const className = displayMode ? 'math-display' : 'math-inline';
    try {
      const result = katex.renderToString(content, {
        displayMode,
        trust: false,
        strict: 'ignore',
        maxExpand: 500,
        maxSize: 20,
      });
      return `<${element} class="${className}" dir="ltr">${result}</${element}>`;
    } catch (error) {
      if (!(error instanceof katex.ParseError) && !(error instanceof RangeError)) throw error;
      return `<${element} class="${className} math-error" dir="ltr" data-title="invalidMath" title="Invalid LaTeX"><code>${escape(content)}</code></${element}>`;
    }
  }

  md.inline.ruler.before('escape', 'math_inline', inlineMath);
  md.block.ruler.after('fence', 'math_display', displayMath, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.math_inline = (tokens, i, options, env) => cachedMath(tokens[i].content, false, env);
  md.renderer.rules.math_display = (tokens, i, options, env) => `${cachedMath(tokens[i].content, true, env)}\n`;
};
