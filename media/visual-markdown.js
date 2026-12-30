import MarkdownIt from 'markdown-it';
import { Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';
import policy from '../src/policy';
import editing from '../src/editing';

const { classifyLink, isRasterPath } = policy;
const {
  MAX_VISUAL_LENGTH, MAX_VISUAL_RECOVERY, MAX_VISUAL_BLOCKS, MAX_VISUAL_LINES, MAX_BLOCK_LENGTH, MAX_BLOCK_TOKENS,
} = editing;
const parser = new MarkdownIt({ html: true, linkify: true });
parser.validateLink = (url) => Boolean(classifyLink(url));
const safeUrl = (url) => typeof url === 'string' && url.length <= 4096 &&
  !/[\s<>"\\]/u.test(url) && Boolean(classifyLink(url));
export const safeLink = safeUrl;
export const safeImage = (url) => safeUrl(url) && isRasterPath(url);

function textNode(tag, extra = {}) {
  return {
    content: 'inline*', group: 'block', toDOM: () => [tag, { dir: 'auto' }, 0],
    parseDOM: [{ tag }], ...extra,
  };
}

const table = tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: {
  align: {
    default: '',
    getFromDOM: (element) => ['left', 'right', 'center'].includes(element.style.textAlign) ? element.style.textAlign : '',
    setDOMAttr: (align, attrs) => {
      if (['left', 'right', 'center'].includes(align)) attrs.style = (attrs.style || '') + 'text-align:' + align + ';';
    },
  },
} });

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: textNode('p'),
    heading: textNode('h1', {
      attrs: { level: { default: 1 } }, defining: true,
      toDOM: (node) => ['h' + node.attrs.level, { dir: 'auto' }, 0],
      parseDOM: Array.from({ length: 6 }, (_, index) => ({ tag: 'h' + (index + 1), attrs: { level: index + 1 } })),
    }),
    blockquote: { content: 'block+', group: 'block', defining: true, toDOM: () => ['blockquote', 0], parseDOM: [{ tag: 'blockquote' }] },
    horizontal_rule: { group: 'block', toDOM: () => ['hr'], parseDOM: [{ tag: 'hr' }] },
    bullet_list: { content: 'list_item+', group: 'block', toDOM: () => ['ul', 0], parseDOM: [{ tag: 'ul' }] },
    ordered_list: {
      attrs: { order: { default: 1 } }, content: 'list_item+', group: 'block',
      toDOM: ({ attrs }) => ['ol', { start: attrs.order }, 0],
      parseDOM: [{ tag: 'ol', getAttrs: (element) => ({ order: element.start }) }],
    },
    list_item: {
      attrs: { checked: { default: null } }, content: 'paragraph block*', defining: true,
      toDOM: ({ attrs }) => ['li', attrs.checked === null ? {} : {
        'data-task': attrs.checked ? 'checked' : 'unchecked',
      }, 0],
      parseDOM: [{ tag: 'li', getAttrs: (element) => ({
        checked: element.hasAttribute('data-task') ? element.dataset.task === 'checked' : null,
      }) }],
    },
    code_block: {
      attrs: { language: { default: '' } }, content: 'text*', marks: '', group: 'block', code: true, defining: true,
      toDOM: ({ attrs }) => ['pre', { dir: 'ltr', 'data-language': attrs.language }, ['code', 0]],
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full', getAttrs: (element) => ({
        language: /^[a-z0-9_+.#-]{0,40}$/i.test(element.dataset.language || '') ? element.dataset.language || '' : '',
      }) }],
    },
    ...table,
    text: { group: 'inline' },
    hard_break: { inline: true, group: 'inline', selectable: false, toDOM: () => ['br'], parseDOM: [{ tag: 'br:not([data-soft])' }] },
    soft_break: { inline: true, group: 'inline', selectable: false, toDOM: () => ['br', { 'data-soft': 'true' }], parseDOM: [{ tag: 'br[data-soft]' }] },
    image: {
      inline: true, group: 'inline', atom: true, attrs: { url: {}, alt: {}, title: { default: '' } },
      toDOM: ({ attrs }) => ['span', {
        class: 'visual-image', 'data-url': attrs.url, 'data-alt': attrs.alt, 'data-title': attrs.title,
      }, '▧ ' + attrs.alt],
      parseDOM: [{ tag: 'span.visual-image', getAttrs: ({ dataset }) => safeImage(dataset.url) ? {
        url: dataset.url, alt: dataset.alt || '', title: dataset.title || '',
      } : false }],
    },
  },
  marks: {
    link: {
      attrs: { url: {}, title: { default: '' } },
      inclusive: false, toDOM: ({ attrs }) => ['span', {
        class: 'visual-link', 'data-url': attrs.url, 'data-title': attrs.title,
      }, 0],
      parseDOM: [{ tag: 'span.visual-link', getAttrs: ({ dataset }) => safeLink(dataset.url) ? {
        url: dataset.url, title: dataset.title || '',
      } : false }],
    },
    strong: { toDOM: () => ['strong', 0], parseDOM: [{ tag: 'strong' }, { tag: 'b' }] },
    em: { toDOM: () => ['em', 0], parseDOM: [{ tag: 'em' }, { tag: 'i' }] },
    strike: { toDOM: () => ['s', 0], parseDOM: [{ tag: 's' }, { tag: 'strike' }] },
    code: { code: true, toDOM: () => ['code', 0], parseDOM: [{ tag: 'code' }] },
  },
});

function parseInline(tokens) {
  const content = [];
  const marks = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        if (token.content) content.push(schema.text(token.content, marks));
        break;
      case 'softbreak': case 'hardbreak':
        content.push(schema.nodes[token.type === 'softbreak' ? 'soft_break' : 'hard_break'].create(null, null, marks));
        break;
      case 'code_inline':
        if (token.content) content.push(schema.text(token.content, [...marks, schema.marks.code.create()]));
        break;
      case 'strong_open': case 'em_open': case 's_open':
        marks.push(schema.marks[token.type === 's_open' ? 'strike' : token.type.slice(0, -5)].create());
        break;
      case 'link_open': {
        const url = token.attrGet('href');
        if (!safeLink(url)) throw new Error('Unsupported link');
        marks.push(schema.marks.link.create({ url, title: token.attrGet('title') || '' }));
        break;
      }
      case 'strong_close': case 'em_close': case 's_close': case 'link_close':
        marks.pop();
        break;
      case 'image': {
        const url = token.attrGet('src');
        if (!safeImage(url) || token.children.some((child) => child.type !== 'text')) throw new Error('Unsupported image');
        const alt = token.children.map((child) => child.content).join('');
        content.push(schema.nodes.image.create({ url, alt, title: token.attrGet('title') || '' }, null, marks));
        break;
      }
      default: throw new Error('Unsupported inline Markdown');
    }
  }
  return content;
}

const BLOCKS = {
  paragraph: 'paragraph', heading: 'heading', blockquote: 'blockquote', bullet_list: 'bullet_list',
  ordered_list: 'ordered_list', list_item: 'list_item', table: 'table', tr: 'table_row', th: 'table_header', td: 'table_cell',
};

function tableText(nodes) {
  return schema.nodes.paragraph.create(null, nodes);
}

function checkedItem(children) {
  const paragraph = children[0];
  const first = paragraph?.firstChild;
  const marker = first?.isText && /^\[([ xX])\](?:[ \t]+|$)/.exec(first.text);
  if (!marker) return null;
  const rest = first.text.slice(marker[0].length);
  const nodes = [];
  if (rest) nodes.push(schema.text(rest, first.marks));
  for (let i = 1; i < paragraph.childCount; i++) nodes.push(paragraph.child(i));
  children[0] = tableText(nodes);
  return { checked: marker[1] !== ' ' };
}

function parseBlocks(tokens) {
  const stack = [{ children: [] }];
  function push(node) { stack.at(-1).children.push(node); }
  for (const token of tokens) {
    const base = token.type.replace(/_(?:open|close)$/, '');
    if (base === 'thead' || base === 'tbody') continue;
    if (token.type === 'inline') {
      const nodes = parseInline(token.children);
      if (['th', 'td'].includes(stack.at(-1).base)) push(tableText(nodes));
      else stack.at(-1).children.push(...nodes);
    } else if (token.type === 'hr') {
      push(schema.nodes.horizontal_rule.create());
    } else if (token.type === 'fence' || token.type === 'code_block') {
      const language = token.info.trim();
      if (!/^[a-z0-9_+.#-]{0,40}$/i.test(language) || /^mermaid$/i.test(language) || /^(?:math|katex|latex|tex)$/i.test(language)) {
        throw new Error('Source-only fence');
      }
      const value = token.content.replace(/\n$/, '');
      push(schema.nodes.code_block.create({ language }, value ? schema.text(value) : null));
    } else if (BLOCKS[base] && token.nesting === 1) {
      stack.push({ base, token, children: [] });
    } else if (BLOCKS[base] && token.nesting === -1 && stack.length > 1) {
      const frame = stack.pop();
      if (frame.base !== base) throw new Error('Unexpected token');
      let attrs = null;
      if (base === 'heading') attrs = { level: Number(frame.token.tag[1]) };
      if (base === 'ordered_list') attrs = { order: Number(frame.token.attrGet('start') || 1) };
      if (base === 'list_item') {
        if (frame.children[0]?.type !== schema.nodes.paragraph) frame.children.unshift(tableText([]));
        attrs = checkedItem(frame.children);
      }
      if (base === 'th' || base === 'td') attrs = { align: /^text-align:(left|center|right)$/.exec(frame.token.attrGet('style') || '')?.[1] || '' };
      push(schema.nodes[BLOCKS[base]].createChecked(attrs, frame.children));
    } else {
      throw new Error('Source-only block');
    }
  }
  return stack[0].children;
}

const sourceOnly = /(^|\n) {0,3}(?:\[![A-Z]+\]|> ?\[![A-Z]+\]|\[\^[^\]]+\]:|\$\$)|(?<!\\)\$|\[\^|\\\([^\n]*?\\\)|\\\[[\s\S]*?\\\]|\]\s*\[[^\]]*\]/;

function toDocument(raw, tokens) {
  if (!raw.trim()) return schema.nodes.doc.createAndFill();
  if (raw.length > MAX_BLOCK_LENGTH || sourceOnly.test(raw)) return null;
  try {
    const input = tokens ?? parser.parse(raw, {});
    if (input.length > MAX_BLOCK_TOKENS) return null;
    const blocks = parseBlocks(input);
    return schema.nodes.doc.createChecked(null, blocks);
  } catch {
    return null;
  }
}

export function countNewlines(text) {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++;
  return count;
}

export function frontmatterLength(source) {
  return (/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(source)?.[0] || '').length;
}

export function lineStartsCount(source) {
  return 1 + countNewlines(source.slice(frontmatterLength(source)));
}

function blockRanges(source, documentStart = true) {
  if (source.length > MAX_VISUAL_LENGTH) return null;
  const blocks = [];
  const emit = (start, end, editable = true) => {
    while (end > start && source[end - 1] === '\n') end--;
    const raw = source.slice(start, end);
    if (raw.trim()) blocks.push({ start, end, raw, editable });
  };
  const frontmatter = documentStart ? source.slice(0, frontmatterLength(source)) : '';
  emit(0, frontmatter.length, false);
  const rest = source.slice(frontmatter.length);
  const offsets = [frontmatter.length];
  for (const newline of rest.matchAll(/\n/g)) {
    if (offsets.length >= MAX_VISUAL_LINES) return null;
    offsets.push(frontmatter.length + newline.index + 1);
  }
  offsets.push(source.length);
  const env = {};
  const tokens = parser.parse(rest, env);
  let end = frontmatter.length;
  for (const token of tokens) {
    if (blocks.length > MAX_VISUAL_BLOCKS) return null;
    if (token.level !== 0 || !token.map || token.nesting < 0) continue;
    const [first, last] = token.map.map((line) => offsets[line]);
    if (first < end) continue;
    emit(end, first, false);
    const raw = source.slice(first, last);
    const withReferences = env.references && token.type !== 'fence' && token.type !== 'code_block' &&
      /\[[^\]]+\]/.test(raw);
    emit(first, last, !withReferences);
    end = last;
  }
  emit(end, source.length, false);
  if (blocks.length > MAX_VISUAL_BLOCKS) return null;
  return blocks;
}

export function withinVisualBudget(source) {
  if (typeof source !== 'string' || source.length > MAX_VISUAL_LENGTH) return null;
  const ranges = blockRanges(source, true);
  if (!ranges) return null;
  return { blocks: ranges.length, lines: lineStartsCount(source) };
}

export function sourceBlocks(source) {
  return blockRanges(source)?.map(({ editable, ...range }) => ({ ...range, doc: editable ? toDocument(range.raw) : null })) ?? null;
}

export function inspectBlockChange(before, oldBlock, replacement, after, documentStart) {
  const measure = (part) => {
    const ranges = blockRanges(before + part + after, documentStart);
    if (!ranges) return null;
    const end = before.length + part.length;
    const neighbors = [];
    let inside = 0;
    for (const range of ranges) {
      if (range.end <= before.length) neighbors.push([range.start, range.end]);
      else if (range.start >= end) neighbors.push([range.start - part.length, range.end - part.length]);
      else if (range.start < before.length || range.end > end) return null;
      else inside++;
    }
    return { neighbors: JSON.stringify(neighbors), inside };
  };
  const oldMeasure = measure(oldBlock);
  const nextMeasure = measure(replacement);
  if (!oldMeasure || !nextMeasure) return null;
  if ((before || after) && oldMeasure.neighbors !== nextMeasure.neighbors) return null;
  return { oldBlocks: oldMeasure.inside, newBlocks: nextMeasure.inside };
}

export function preservesBlockNeighbors(before, oldBlock, replacement, after, documentStart) {
  if (!before && !after) return true;
  return inspectBlockChange(before, oldBlock, replacement, after, documentStart) !== null;
}

function jsonStringLowerBound(text, budget) {
  let size = 2;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 34 || code === 92 || code === 10 || code === 13 || code === 9) size += 2;
    else if (code < 32) size += 6;
    else size += 1;
    if (size > budget) return Infinity;
  }
  return size;
}

export function estimateVisualJsonSize(doc, sourceSnippet = '', limit = MAX_VISUAL_RECOVERY) {
  if (!doc || doc.content.size > limit) return Infinity;
  let total = 32 + jsonStringLowerBound(sourceSnippet, limit);
  if (total > limit) return Infinity;
  let nodeCount = 0;
  const walk = (node) => {
    nodeCount++;
    if (nodeCount > MAX_BLOCK_TOKENS) { total = Infinity; return; }
    total += 12;
    if (total > limit) { total = Infinity; return; }
    if (node.attrs) {
      for (const value of Object.values(node.attrs)) {
        if (typeof value === 'string') total += jsonStringLowerBound(value, limit - total);
        if (total > limit) { total = Infinity; return; }
      }
    }
    if (node.marks?.length) {
      for (const mark of node.marks) {
        total += 12;
        if (mark.attrs) {
          for (const value of Object.values(mark.attrs)) {
            if (typeof value === 'string') total += jsonStringLowerBound(value, limit - total);
            if (total > limit) { total = Infinity; return; }
          }
        }
        if (total > limit) { total = Infinity; return; }
      }
    }
    if (node.isText) {
      total += jsonStringLowerBound(node.text || '', limit - total);
      if (total > limit) total = Infinity;
      return;
    }
    for (let i = 0; i < node.childCount; i++) {
      walk(node.child(i));
      if (total > limit) return;
    }
  };
  walk(doc);
  return total;
}

function repeatFence(text, minimum, symbol) {
  let longest = minimum - 1;
  for (const run of text.matchAll(symbol === '`' ? /`+/g : /~+/g)) longest = Math.max(longest, run[0].length);
  return symbol.repeat(longest + 1);
}

const escapeText = (text) => text.replace(/([\\`*_{}\[\]()#+.!$<>|~=&:\-])/g, '\\$1');
const escapeEntity = (value) => value.replaceAll('&', '&amp;');
const destination = (url) => '<' + escapeEntity(url) + '>';
const title = (value) => value ? ' "' + escapeEntity(value).replace(/[\\"]/g, '\\$&') + '"' : '';
const tablePipes = (value) => value.replaceAll('|', '\\|');

function serializeText(child) {
  switch (child.type.name) {
    case 'hard_break': return '  \n';
    case 'soft_break': return '\n';
    case 'image': {
      const { url, alt, title: label } = child.attrs;
      return safeImage(url) ? '![' + escapeText(alt) + '](' + destination(url) + title(label) + ')' : escapeText(alt);
    }
    default: return escapeText(child.text);
  }
}

function markedText(children, depth, delimiters) {
  let output = '';
  for (let first = 0; first < children.length;) {
    const child = children[first];
    const mark = child.marks[depth];
    let end = first + 1;
    if (!mark) {
      output += serializeText(child);
    } else {
      while (end < children.length && mark.eq(children[end].marks[depth] || {})) end++;
      const run = children.slice(first, end);
      if (mark.type.name === 'code' && run.every((entry) => entry.isText)) {
        const text = run.map((entry) => entry.text).join('');
        const fence = repeatFence(text, 1, '`');
        const pad = /^\s|`$|^`|\s$/.test(text) && /\S/.test(text) ? ' ' : '';
        output += fence + pad + text + pad + fence;
      } else {
        const text = markedText(run, depth + 1, delimiters);
        const delimiter = delimiters[mark.type.name];
        const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
        if (delimiter && inner) output += before + delimiter + inner + delimiter + after;
        else if (mark.type.name === 'link' && safeLink(mark.attrs.url)) {
          output += '[' + text + '](' + destination(mark.attrs.url) + title(mark.attrs.title) + ')';
        } else output += text;
      }
    }
    first = end;
  }
  return output;
}

function serializeInline(node, delimiters) {
  const children = [];
  node.forEach((child) => children.push(child));
  // Markdown trims literal outer whitespace. Entities preserve text typed at either edge.
  return markedText(children, 0, delimiters).replace(/^[ \t]+|[ \t]+$/g, (edge) =>
    edge.replace(/ /g, '&#32;').replace(/\t/g, '&#9;'));
}

export function originalCells(raw, doc) {
  if (doc?.childCount !== 1 || doc.firstChild.type.name !== 'table') return null;
  const rows = [];
  for (const token of parser.parse(raw, {})) {
    if (token.type === 'tr_open') rows.push([]);
    if (token.type === 'inline') rows.at(-1).push(token.content);
  }
  return { table: doc.firstChild, rows };
}

function rowsOf(node, delimiters, original) {
  const rows = [];
  node.forEach((row, _offset, rowIndex) => {
    const values = [];
    row.forEach((cell, _position, column) => {
      if (cell.childCount !== 1) throw new Error('Cannot represent a multi-paragraph table cell');
      const saved = original?.table.maybeChild(rowIndex)?.maybeChild(column);
      const text = saved?.eq(cell) ? original.rows[rowIndex][column] : serializeInline(cell.firstChild, delimiters);
      if (/[\r\n]/.test(text)) throw new Error('Cannot represent a multiline table cell');
      // The table tokenizer consumes one backslash before each pipe, before inline parsing.
      values.push(tablePipes(text));
    });
    rows.push(values);
  });
  return rows;
}

function serializeBlock(node, delimiters, original) {
  switch (node.type.name) {
    case 'paragraph': return serializeInline(node, delimiters);
    case 'heading': return '#'.repeat(node.attrs.level) + ' ' + serializeInline(node, delimiters);
    case 'horizontal_rule': return '***';
    case 'blockquote': return serializeBlocks(node, delimiters).split('\n').map((line) => '> ' + line).join('\n');
    case 'code_block': {
      const fence = repeatFence(node.textContent, 3, '`');
      return fence + node.attrs.language + '\n' + node.textContent + '\n' + fence;
    }
    case 'bullet_list': case 'ordered_list': {
      const items = [];
      node.forEach((item, _offset, index) => {
        const marker = node.type.name === 'ordered_list' ? (node.attrs.order + index) + '. ' : '- ';
        const check = item.attrs.checked === null ? '' : item.attrs.checked ? '[x] ' : '[ ] ';
        const parts = [];
        item.forEach((part, _position, childIndex) => {
          const text = serializeBlock(part, delimiters);
          if (childIndex > 0 && !['bullet_list', 'ordered_list'].includes(part.type.name)) parts.push('');
          parts.push(text);
        });
        const lines = (check + parts.join('\n')).split('\n');
        items.push(marker + lines[0] + lines.slice(1).map((line) => '\n' + ' '.repeat(marker.length) + line).join(''));
      });
      return items.join('\n');
    }
    case 'table': {
      const rows = rowsOf(node, delimiters, original);
      const delimiter = [];
      node.firstChild.forEach((cell) => delimiter.push(({ left: ':---', center: ':---:', right: '---:' })[cell.attrs.align] || '---'));
      rows.splice(1, 0, delimiter);
      return rows.map((row) => '| ' + row.join(' | ') + ' |').join('\n');
    }
    default: throw new Error('Unexpected visual block');
  }
}

function serializeBlocks(doc, delimiters, original) {
  const blocks = [];
  doc.forEach((node) => blocks.push(serializeBlock(node, delimiters, doc.childCount === 1 ? original : null)));
  return blocks.join('\n\n');
}

function withoutEdgePlaceholders(doc) {
  const nodes = [...doc.content.content];
  const empty = (node) => node?.type === schema.nodes.paragraph && !node.childCount;
  while (empty(nodes[0])) nodes.shift();
  while (empty(nodes.at(-1))) nodes.pop();
  return nodes.length ? schema.nodes.doc.createChecked(null, nodes) : schema.nodes.doc.createAndFill();
}

export function serializeMarkdown(doc, original) {
  if (doc.content.size > MAX_BLOCK_LENGTH) throw new Error('Cannot represent an oversized Visual block');
  const intended = withoutEdgePlaceholders(doc);
  for (const em of ['*', '_']) {
    const markdown = serializeBlocks(intended, { strong: '**', em, strike: '~~' }, original);
    if (toDocument(markdown)?.eq(intended)) return markdown;
  }
  throw new Error('Cannot represent this Visual change as Markdown');
}
