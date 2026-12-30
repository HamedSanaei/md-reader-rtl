import { DOMSerializer } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, goToNextCell, tableEditing } from 'prosemirror-tables';
import {
  countNewlines, estimateVisualJsonSize, frontmatterLength, inspectBlockChange,
  lineStartsCount, originalCells, safeImage, safeLink, schema, serializeMarkdown,
  sourceBlocks, withinVisualBudget,
} from './visual-markdown';
import editing from '../src/editing';

const { MAX_EDIT_LENGTH, MAX_VISUAL_BLOCKS, MAX_VISUAL_LENGTH, MAX_VISUAL_LINES, MAX_VISUAL_RECOVERY } = editing;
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

export function createVisualEditor(container, {
  onChange, onProblem, onLimit, onBudgetExceeded, canRecover, t, showPreview,
}) {
  let source = '';
  let selected;
  let view;
  let composing = false;
  let rawSelection;
  let lastAdmittedOpaque = '';
  let blocked = false;
  let docBlocks = 0;
  let docLines = 1;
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

  function updateBlock(text, original = false) {
    const before = source.slice(0, selected.start);
    const after = source.slice(selected.end);
    // Keep newly formatted blocks separate even when the original only had one line break.
    const prefix = original || !text || !before || /\n[ \t]*\n$/.test(before) ? '' :
      selected.append ? before.endsWith('\n') ? '\n' : '\n\n' : before.endsWith('\n') ? '\n' : '';
    const suffix = !original && text && /^\n[ \t]*\S/.test(after) ? '\n' : '';
    const replacement = prefix + text + suffix;
    const previous = selected.element.previousElementSibling?.block;
    const nextBlock = selected.element.nextElementSibling?.block;
    const left = previous?.start ?? 0;
    const right = nextBlock?.end ?? source.length;
    const oldBlock = source.slice(selected.start, selected.end);
    const delta = replacement.length - (selected.end - selected.start);
    const budgetError = (message) => Object.assign(new Error(message), { budget: true });
    if (source.length + delta > MAX_VISUAL_LENGTH) throw budgetError('Visual source budget exceeded');
    if (replacement === oldBlock) return false;
    const fmLen = frontmatterLength(source);
    const touchesFrontmatter = selected.start < fmLen ||
      (left === 0 && (oldBlock.startsWith('---') || replacement.startsWith('---')));
    let nextLines = docLines + countNewlines(replacement) - countNewlines(oldBlock);
    let nextBlocks;
    if (touchesFrontmatter) {
      const candidate = before + replacement + after;
      const budget = withinVisualBudget(candidate);
      if (!budget) throw budgetError('Visual source budget exceeded');
      nextLines = budget.lines;
      nextBlocks = budget.blocks;
    } else if (nextLines > MAX_VISUAL_LINES) {
      throw budgetError('Visual line budget exceeded');
    }
    const inspected = inspectBlockChange(source.slice(left, selected.start), oldBlock, replacement,
      source.slice(selected.end, right), left === 0);
    if (!inspected) throw new Error('Changing this block would change a neighbor');
    if (nextBlocks === undefined) nextBlocks = docBlocks - inspected.oldBlocks + inspected.newBlocks;
    if (nextBlocks > MAX_VISUAL_BLOCKS) throw budgetError('Visual block budget exceeded');
    source = before + replacement + after;
    selected.end = selected.start + replacement.length;
    selected.raw = text;
    selected.prefix = prefix.length;
    selected.suffix = suffix.length;
    docBlocks = nextBlocks;
    docLines = nextLines;
    for (let next = selected.element.nextElementSibling; next; next = next.nextElementSibling) {
      next.block.start += delta;
      next.block.end += delta;
    }
    return true;
  }

  function updateOpaque(value) {
    // Source changes are explicit and do not go through the Visual serializer.
    const { start, end } = selected;
    const normalized = value.replace(/\r\n?/g, '\n');
    const next = source.slice(0, start) + normalized + source.slice(end);
    if (normalized.includes('\0') || next.length > MAX_EDIT_LENGTH) {
      if (rawSelection) rawSelection.value = lastAdmittedOpaque;
      onLimit();
      return;
    }
    if (next.length > MAX_VISUAL_LENGTH) {
      const attempt = normalized.length + selected.raw.length <= MAX_VISUAL_RECOVERY
        ? canRecover({ start, end, source: selected.raw, opaqueBlock: normalized })
        : null;
      if (!attempt) {
        if (rawSelection) rawSelection.value = lastAdmittedOpaque;
        onLimit();
        return;
      }
      lastAdmittedOpaque = normalized;
      blocked = true;
      onProblem(attempt, 'budget');
      return;
    }
    const lineDelta = countNewlines(normalized) - countNewlines(selected.raw);
    const needsFullCheck = start < frontmatterLength(source) || start === 0 ||
      docLines + lineDelta > MAX_VISUAL_LINES || normalized.includes('\n') || selected.raw.includes('\n');
    const budget = needsFullCheck ? withinVisualBudget(next) : { blocks: docBlocks, lines: docLines + lineDelta };
    const delta = normalized.length - (end - start);
    selected.end = start + normalized.length;
    selected.raw = normalized;
    lastAdmittedOpaque = normalized;
    source = next;
    for (let entry = selected.element.nextElementSibling; entry; entry = entry.nextElementSibling) {
      entry.block.start += delta;
      entry.block.end += delta;
    }
    if (budget) {
      docBlocks = budget.blocks;
      docLines = budget.lines;
    }
    blocked = false;
    onProblem(null);
    onChange(source);
    if (!budget) onBudgetExceeded();
  }

  function activateOpaque(entry) {
    sourceNotice.hidden = false;
    showPreview();
    const textarea = document.createElement('textarea');
    textarea.dir = 'auto';
    textarea.value = selected.raw;
    lastAdmittedOpaque = selected.raw;
    textarea.setAttribute('aria-label', t('editorOpaque'));
    textarea.addEventListener('paste', (event) => {
      const text = event.clipboardData?.getData('text/plain');
      if (typeof text !== 'string') return;
      const normalized = text.replace(/\r\n?/g, '\n');
      const selStart = textarea.selectionStart ?? textarea.value.length;
      const selEnd = textarea.selectionEnd ?? textarea.value.length;
      const candidateVal = textarea.value.slice(0, selStart) + normalized + textarea.value.slice(selEnd);
      const candidateSourceLen = source.length - (selected.end - selected.start) + candidateVal.length;
      if (normalized.includes('\0') || candidateSourceLen > MAX_EDIT_LENGTH ||
          (candidateSourceLen > MAX_VISUAL_LENGTH && candidateVal.length + selected.raw.length > MAX_VISUAL_RECOVERY)) {
        event.preventDefault();
        onLimit();
      }
    });
    textarea.addEventListener('compositionstart', () => { composing = true; });
    textarea.addEventListener('compositionend', () => {
      composing = false;
      updateOpaque(textarea.value);
    });
    textarea.addEventListener('input', () => { if (!composing) updateOpaque(textarea.value); });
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
    if (!entry || composing || blocked || entry === selected?.element) return;
    if (selected) {
      const prior = selected.element;
      if (rawSelection && selected.raw !== selected.originalRaw) {
        const target = entry.block;
        if (!drawBlocks()) {
          onBudgetExceeded();
          return;
        }
        entry = target.append ? blocks.lastElementChild : [...blocks.children].find(({ block }) =>
          !block.append && block.start <= target.start && target.start < block.end);
      } else {
        const { append, raw, start, end, prefix, suffix } = selected;
        const doc = view?.state.doc ?? selected.doc;
        view?.destroy();
        view = selected = rawSelection = null;
        if (raw || append) {
          const emptyAppend = append && !raw;
          prior.block = { start: start + prefix, end: end - suffix, raw, doc, append: emptyAppend };
          paintBlock(prior);
          if (append && !emptyAppend) blocks.append(createBlock(appendBlock()));
        } else prior.remove();
      }
    }
    if (!entry) return;
    selected = {
      ...entry.block, element: entry, originalRaw: entry.block.raw, originalDoc: entry.block.doc,
      cells: originalCells(entry.block.raw, entry.block.doc), prefix: 0, suffix: 0,
    };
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
            if (!blocked) onChange(source);
          }, 40);
          return false;
        },
      },
      // Rich clipboard HTML, dropped files and remote image URLs never enter the visual schema.
      handlePaste(editor, event) {
        const text = event.clipboardData?.getData('text/plain');
        event.preventDefault();
        if (!text || text.includes('\0')) return true;
        const normalized = text.replace(/\r\n?/g, '\n');
        if (normalized.length > MAX_VISUAL_LENGTH) {
          onLimit();
          return true;
        }
        editor.dispatch(editor.state.tr.insertText(normalized));
        return true;
      },
      handleDrop(_editor, event) { event.preventDefault(); event.stopPropagation(); return true; },
      dispatchTransaction(transaction) {
        const nextState = view.state.apply(transaction);
        if (!transaction.docChanged) {
          view.updateState(nextState);
          refreshToolbar();
          return;
        }
        const doc = nextState.doc;
        try {
          const original = doc.eq(selected.originalDoc);
          const text = original ? selected.originalRaw : serializeMarkdown(doc, selected.cells);
          const changed = updateBlock(text, original);
          view.updateState(nextState);
          blocked = false;
          onProblem(null);
          if (changed) onChange(source);
        } catch (error) {
          const estimated = estimateVisualJsonSize(doc, selected.raw, MAX_VISUAL_RECOVERY);
          const attempt = estimated <= MAX_VISUAL_RECOVERY
            ? canRecover({ start: selected.start, end: selected.end, source: selected.raw, visualBlock: doc.toJSON() })
            : null;
          if (!attempt) {
            onLimit();
            refreshToolbar();
            return;
          }
          view.updateState(nextState);
          blocked = true;
          onProblem(attempt, error?.budget ? 'budget' : 'unrepresentable');
        }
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

  function paintBlock(element) {
    const { block } = element;
    element.classList.remove('selected');
    element.tabIndex = 0;
    element.replaceChildren();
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
  }

  function createBlock(block) {
    const element = document.createElement('section');
    element.className = 'visual-block';
    element.block = block;
    paintBlock(element);
    element.addEventListener('click', (event) => openBlock(element, event));
    element.addEventListener('keydown', (event) => {
      if (event.target !== element || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      openBlock(element);
    });
    return element;
  }

  function appendBlock() {
    return { start: source.length, end: source.length, raw: '', append: true, doc: nodes.doc.createAndFill() };
  }

  function renderModels(models) {
    view?.destroy();
    view = selected = rawSelection = null;
    sourceNotice.hidden = true;
    blocks.replaceChildren();
    docBlocks = models.length;
    docLines = lineStartsCount(source);
    const fragment = document.createDocumentFragment();
    for (const block of models) fragment.append(createBlock(block));
    fragment.append(createBlock(appendBlock()));
    blocks.append(fragment);
    return true;
  }

  function drawBlocks() {
    const models = sourceBlocks(source);
    if (!models) return false;
    return renderModels(models);
  }

  updateLabels();
  return {
    get composing() { return composing; },
    setSource(next, force = false) {
      if (next === source && blocks.childElementCount && !force && !blocked) return true;
      const models = sourceBlocks(next);
      if (!models) return false;
      if (modal.open) modal.close();
      source = next;
      composing = blocked = false;
      return renderModels(models);
    },
    updateLabels,
  };
}
