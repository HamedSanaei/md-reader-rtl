'use strict';

const highlight = require('highlight.js/lib/common');
const footnote = require('markdown-it-footnote');

const MAX_HIGHLIGHT_SOURCE = 48 * 1024;
const ALIGNMENT = /^text-align:(left|center|right)$/;
const ADMONITION = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i;

function addAdmonitions(state) {
  const { tokens } = state;
  const updated = [];
  for (let i = 0; i < tokens.length; i++) {
    const quote = tokens[i];
    updated.push(quote);
    if (quote.type !== 'blockquote_open' || tokens[i + 1]?.type !== 'paragraph_open') continue;
    const inline = tokens[i + 2];
    if (inline?.type !== 'inline') continue;
    const match = inline.content.match(ADMONITION);
    if (!match) continue;

    const kind = match[1].toLowerCase();
    quote.attrJoin('class', `admonition admonition-${kind}`);
    const label = new state.Token('admonition_title', 'p', 0);
    label.content = kind[0].toUpperCase() + kind.slice(1);
    label.block = true;
    updated.push(label);
    if (match[0].length === inline.content.length) {
      i += 3;
    } else {
      inline.content = inline.content.slice(match[0].length);
    }
  }
  state.tokens = updated;
}

module.exports = function extendedMarkdown(md) {
  const escape = md.utils.escapeHtml;
  md.use(footnote);
  const rules = md.renderer.rules;
  rules.footnote_anchor_name = (tokens, i) => `:${tokens[i].meta.id + 1}`;
  const footnoteBacklink = rules.footnote_anchor;
  rules.footnote_anchor = (...args) => footnoteBacklink(...args).replace('class="footnote-backref"',
    'class="footnote-backref" aria-label="' + escape(args[3]?.messages?.backFootnote || 'Back to footnote reference') + '" data-label="backFootnote"');

  md.core.ruler.after('block', 'github_admonitions', addAdmonitions);
  rules.admonition_title = (tokens, i, _options, env) => `<p class="admonition-title"><strong>${escape(env.messages?.[tokens[i].content.toLowerCase()] || tokens[i].content)}</strong></p>\n`;

  rules.table_open = (tokens, i, options, env, renderer) => {
    const direction = tokens[i].attrGet('dir');
    const dir = direction ? ` dir="${direction}"` : '';
    return `<div class="table-scroll" tabindex="0" role="region" data-label="table" aria-label="${escape(env.messages?.table || 'Markdown table')}"${dir}>${renderer.renderToken(tokens, i, options)}`;
  };
  rules.table_close = () => '</table></div>\n';
  rules.th_open = rules.td_open = (tokens, i, options, _env, renderer) => {
    const token = tokens[i];
    const index = token.attrIndex('style');
    if (index >= 0) {
      const alignment = token.attrs[index][1].match(ALIGNMENT);
      token.attrs.splice(index, 1);
      if (alignment) token.attrJoin('class', `align-${alignment[1]}`);
    }
    return renderer.renderToken(tokens, i, options);
  };

  function codeBlock(token, language, env) {
    let code = escape(token.content);
    if (language && token.content.length <= MAX_HIGHLIGHT_SOURCE && highlight.getLanguage(language)) {
      code = highlight.highlight(token.content, { language, ignoreIllegals: true }).value;
    }
    const languageClass = language ? ` class="language-${escape(language)}"` : '';
    return `<div class="code-block" dir="ltr"><button class="copy-code" type="button" data-text="copyCode">${escape(env.messages?.copyCode || 'Copy code')}</button>` +
      `<pre tabindex="0" role="region" data-label="codeBlock" aria-label="${escape(env.messages?.codeBlock || 'Code block')}"><code${languageClass}>${code}</code></pre></div>\n`;
  }

  rules.fence = (tokens, i, _options, env) => {
    const token = tokens[i];
    const info = md.utils.unescapeAll(token.info).trim().toLowerCase();
    if (info === 'mermaid') {
      return `<figure class="diagram" dir="ltr"><pre class="diagram-source"><code>${escape(token.content)}</code></pre></figure>\n`;
    }
    return codeBlock(token, info.split(/\s+/, 1)[0], env);
  };
  rules.code_block = (tokens, i, _options, env) => codeBlock(tokens[i], '', env);
};
