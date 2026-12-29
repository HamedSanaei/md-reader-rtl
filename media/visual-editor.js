import { DOMSerializer } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, goToNextCell, tableEditing } from 'prosemirror-tables';
import { safeImage, safeLink, schema, serializeMarkdown, sourceBlocks } from './visual-markdown';

const nodes = schema.nodes;
const marks = schema.marks;
const viewSerializer = DOMSerializer.fromSchema(schema);

function currentNode(state, type) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type === type) return { node: $from.node(depth), position: $from.before(depth) };
  }
  return null;
}

function makeTable() {
  const row = (type) => nodes.table_row.create(null,
    Array.from({ length: 2 }, () => type.createAndFill()));
  return nodes.table.create(null, [row(nodes.table_header), row(nodes.table_cell), row(nodes.table_cell)]);
}

function insert(node) {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.replaceSelectionWith(node).scrollIntoView());
    return true;
  };
}

function task(state, dispatch) {
  const item = currentNode(state, nodes.list_item);
  if (item) {
    if (dispatch) dispatch(state.tr.setNodeMarkup(item.position, undefined, { checked: item.node.attrs.checked === null ? false : !item.node.attrs.checked }));
    return true;
  }
  return wrapInList(nodes.bullet_list)(state, dispatch && ((transaction) => {
    const listItem = currentNode({ selection: transaction.selection }, nodes.list_item);
    if (listItem) transaction.setNodeMarkup(listItem.position, undefined, { checked: false });
    dispatch(transaction);
  }));
}

function keyBindings() {
  const nextCell = goToNextCell(1);
  const previousCell = goToNextCell(-1);
  return {
    'Mod-b': toggleMark(marks.strong),
    'Mod-i': toggleMark(marks.em),
    'Mod-Shift-x': toggleMark(marks.strike),
    'Mod-`': toggleMark(marks.code),
    'Mod-z': undo,
    'Mod-y': redo,
    'Mod-Shift-z': redo,
    Enter: splitListItem(nodes.list_item),
    Tab: (state, dispatch) => nextCell(state, dispatch) || sinkListItem(nodes.list_item)(state, dispatch),
    'Shift-Tab': (state, dispatch) => previousCell(state, dispatch) || liftListItem(nodes.list_item)(state, dispatch),
  };
}

export function createVisualEditor(container, onChange, t, showPreview) {
  let source = '';
  let selected;
  let view;
  let composing = false;
  let rawSelection;
  const bar = document.createElement('div');
  bar.className = 'visual-formatting';
  bar.setAttribute('role', 'group');
  const blocks = document.createElement('div');
  blocks.className = 'visual-blocks';
  const modal = document.createElement('dialog');
  const commands = [];
  const sourceNotice = document.createElement('p');
  sourceNotice.className = 'editor-status';
  sourceNotice.hidden = true;
  container.append(bar, sourceNotice, blocks, modal);

  function invoke(command) {
    if (!view) openBlock([...blocks.children].find((entry) => entry.block?.doc) || blocks.lastElementChild);
    if (!view || composing) return;
    command(view.state, view.dispatch, view);
    if (!modal.open) view.focus();
  }

  function add(key, action, attributes = {}) {
    const control = Object.assign(document.createElement('button'), { type: 'button', ...attributes });
    control.addEventListener('mousedown', (event) => event.preventDefault());
    control.addEventListener('click', () => action());
    bar.append(control);
    commands.push([control, key]);
  }

  function fields(key, definition, finish) {
    if (modal.open) return;
    const form = document.createElement('form');
    form.method = 'dialog';
    const title = document.createElement('h2');
    title.textContent = t(key);
    form.append(title);
    const inputs = definition.map(([label, value, max]) => {
      const row = document.createElement('label');
      row.textContent = t(label);
      const input = document.createElement('input');
      input.value = value;
      input.maxLength = max;
      input.dir = 'auto';
      row.append(input);
      form.append(row);
      return input;
    });
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const apply = document.createElement('button');
    apply.textContent = t('editorApply');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('editorCancel');
    cancel.addEventListener('click', () => modal.close());
    form.append(error, apply, cancel);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (finish(inputs.map((input) => input.value.trim()))) modal.close();
      else error.textContent = t('editorInvalidField');
    });
    modal.replaceChildren(form);
    modal.addEventListener('close', () => view?.focus(), { once: true });
    modal.showModal();
  }

  function link() {
    invoke((state) => {
      const { from, to } = state.selection;
      const label = state.doc.textBetween(from, to, ' ');
      fields('editorLink', [['editorUrl', '', 4096], ['editorLabel', label, 500]], ([url, text]) => {
        if (!view || view.state !== state) return false;
        if (!url && from !== to) {
          view.dispatch(state.tr.removeMark(from, to, marks.link));
        } else if (safeLink(url) && text) {
          view.dispatch(state.tr.replaceWith(from, to, schema.text(text, [marks.link.create({ url })])));
        } else return false;
        return true;
      });
      return true;
    });
  }

  function image() {
    invoke((state) => {
      fields('editorImage', [['editorPath', '', 4096], ['editorLabel', '', 500]], ([url, alt]) => {
        url = url.replaceAll(' ', '%20');
        if (!view || view.state !== state || !safeImage(url)) return false;
        view.dispatch(state.tr.replaceSelectionWith(nodes.image.create({ url, alt })));
        showPreview();
        return true;
      });
      return true;
    });
  }

  function language() {
    invoke((state) => {
      const fence = currentNode(state, nodes.code_block);
      fields('editorLanguage', [['editorLanguage', fence?.node.attrs.language || '', 40]], ([value]) => {
        if (!view || view.state !== state || !/^[a-z0-9_+.#-]{0,40}$/i.test(value) ||
            /^(?:mermaid|math|katex|latex|tex)$/i.test(value)) return false;
        if (fence) view.dispatch(state.tr.setNodeMarkup(fence.position, undefined, { language: value }));
        else setBlockType(nodes.code_block, { language: value })(state, view.dispatch);
        return true;
      });
      return true;
    });
  }

  const format = document.createElement('select');
  for (let level = 0; level <= 6; level++) {
    const option = document.createElement('option');
    option.value = String(level);
    format.append(option);
  }
  format.addEventListener('change', () => {
    const level = Number(format.value);
    invoke(setBlockType(level ? nodes.heading : nodes.paragraph, level ? { level } : undefined));
  });
  bar.append(format);
  for (const [key, command] of [
    ['editorBold', toggleMark(marks.strong)], ['editorItalic', toggleMark(marks.em)],
    ['editorStrike', toggleMark(marks.strike)], ['editorInlineCode', toggleMark(marks.code)],
    ['editorQuote', wrapIn(nodes.blockquote)], ['editorRule', insert(nodes.horizontal_rule.create())],
    ['editorBullet', wrapInList(nodes.bullet_list)], ['editorOrdered', wrapInList(nodes.ordered_list)],
    ['editorTask', task], ['editorCode', setBlockType(nodes.code_block)], ['editorUndo', undo], ['editorRedo', redo],
    ['editorTable', (state, dispatch) => insert(makeTable())(state, dispatch)],
    ['editorAddRow', addRowAfter], ['editorAddColumn', addColumnAfter],
    ['editorDeleteRow', deleteRow], ['editorDeleteColumn', deleteColumn], ['editorDeleteTable', deleteTable],
  ]) add(key, () => invoke(command));
  add('editorLink', link);
  add('editorImage', image);
  add('editorLanguage', language);

  function updateLabels() {
    bar.setAttribute('aria-label', t('editorFormatting'));
    format.setAttribute('aria-label', t('editorParagraph'));
    for (const option of format.options) option.textContent = option.value === '0' ? t('editorParagraph') : t('editorHeading') + ' ' + option.value;
    for (const [control, key] of commands) {
      control.textContent = t(key);
      control.title = t(key);
    }
    for (const entry of blocks.querySelectorAll('[data-editor-label]')) {
      entry.setAttribute('aria-label', t(entry.dataset.editorLabel));
      if (entry.tagName === 'BUTTON') entry.textContent = t(entry.dataset.editorLabel);
    }
    sourceNotice.textContent = t('editorOpaque');
    if (rawSelection) rawSelection.setAttribute('aria-label', t('editorOpaque'));
    view?.setProps({ attributes: { 'aria-label': t('editorVisual'), dir: 'auto', spellcheck: 'false' } });
  }

  function updateBlock(text) {
    if (text === selected.raw) return;
    const before = source.slice(0, selected.start);
    const join = selected.append && text && before && !before.endsWith('\n\n') ? before.endsWith('\n') ? '\n' : '\n\n' : '';
    source = before + join + text + source.slice(selected.end);
    selected.end = selected.start + join.length + text.length;
    selected.raw = text;
    onChange(source);
  }

  function activateOpaque(entry) {
    sourceNotice.hidden = false;
    showPreview();
    const textarea = document.createElement('textarea');
    textarea.dir = 'auto';
    textarea.value = selected.raw;
    textarea.setAttribute('aria-label', t('editorOpaque'));
    textarea.addEventListener('compositionstart', () => { composing = true; });
    textarea.addEventListener('compositionend', () => {
      composing = false;
      updateBlock(textarea.value);
      onChange(source);
    });
    textarea.addEventListener('input', () => { if (!composing) updateBlock(textarea.value); });
    entry.replaceChildren(textarea);
    rawSelection = textarea;
    textarea.focus();
  }

  function refreshToolbar() {
    if (!view) return;
    const header = currentNode(view.state, nodes.heading);
    format.value = String(header?.node.attrs.level || 0);
  }

  function openBlock(entry, coordinates) {
    if (!entry || composing || (entry === selected?.element)) return;
    const position = entry.block.start;
    if (selected) {
      drawBlocks();
      entry = [...blocks.children].find((candidate) => candidate.block.start <= position && candidate.block.end >= position) ||
        [...blocks.children].find((candidate) => candidate.block.start > position) || blocks.lastElementChild;
    }
    if (!entry) return;
    selected = { ...entry.block, element: entry };
    entry.classList.add('selected');
    entry.removeAttribute('tabindex');
    if (!selected.doc) { activateOpaque(entry); return; }
    sourceNotice.hidden = true;
    entry.replaceChildren();
    view = new EditorView(entry, {
      state: EditorState.create({
        doc: selected.doc,
        plugins: [history(), keymap(keyBindings()), keymap(baseKeymap), tableEditing()],
      }),
      attributes: { 'aria-label': t('editorVisual'), dir: 'auto', spellcheck: 'false' },
      handleDOMEvents: {
        compositionstart() { composing = true; return false; },
        compositionend(editor) {
          setTimeout(() => {
            if (view !== editor) return;
            composing = false;
            onChange(source);
          }, 40);
          return false;
        },
      },
      // Rich clipboard HTML, dropped files and remote image URLs never enter the visual schema.
      handlePaste(editor, event) {
        const text = event.clipboardData?.getData('text/plain');
        event.preventDefault();
        if (text && text.length <= 1_000_000 && !text.includes('\0')) {
          editor.dispatch(editor.state.tr.insertText(text.replace(/\r\n?/g, '\n')));
        }
        return true;
      },
      handleDrop(_editor, event) { event.preventDefault(); event.stopPropagation(); return true; },
      dispatchTransaction(transaction) {
        view.updateState(view.state.apply(transaction));
        if (transaction.docChanged) updateBlock(serializeMarkdown(view.state.doc));
        refreshToolbar();
      },
    });
    if (coordinates) {
      const hit = view.posAtCoords({ left: coordinates.clientX, top: coordinates.clientY });
      if (hit) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
    }
    view.focus();
    refreshToolbar();
  }

  function drawBlocks() {
    view?.destroy();
    view = selected = rawSelection = null;
    sourceNotice.hidden = true;
    blocks.replaceChildren();
    const models = sourceBlocks(source);
    models.push({ start: source.length, end: source.length, raw: '', append: true, doc: nodes.doc.createAndFill() });
    const fragment = document.createDocumentFragment();
    for (const block of models) {
      const element = document.createElement('section');
      element.tabIndex = 0;
      element.className = 'visual-block';
      element.block = block;
      if (block.append || !block.doc) {
        const label = block.append ? 'editorNewBlock' : 'editorOpaque';
        const control = document.createElement('button');
        control.type = 'button';
        control.dataset.editorLabel = label;
        control.textContent = t(label);
        element.append(control);
        if (!block.append) {
          const excerpt = document.createElement('pre');
          excerpt.dir = 'auto';
          excerpt.textContent = block.raw.split('\n', 4).join('\n');
          element.append(excerpt);
        }
      } else {
        element.append(viewSerializer.serializeFragment(block.doc.content));
      }
      element.addEventListener('click', (event) => openBlock(element, event));
      element.addEventListener('keydown', (event) => {
        if (event.target !== element || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        openBlock(element);
      });
      fragment.append(element);
    }
    blocks.append(fragment);
  }

  updateLabels();
  return {
    get composing() { return composing; },
    setSource(next) {
      if (next === source && blocks.childElementCount) return;
      if (modal.open) modal.close();
      source = next;
      composing = false;
      drawBlocks();
    },
    updateLabels,
  };
}
