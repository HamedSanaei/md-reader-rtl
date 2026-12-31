'use strict';

(function () {
  const equivalents = { 'ي': 'ی', 'ى': 'ی', 'ك': 'ک' };
  const marks = /\p{M}/gu;
  const invisible = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu;
  const blockTags = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DETAILS', 'DIV', 'DL', 'DT', 'DD',
    'FIGCAPTION', 'FIGURE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'LI', 'OL', 'P', 'PRE', 'SECTION',
    'SUMMARY', 'TABLE', 'TD', 'TH', 'UL']);

  function fold(value, withOffsets = false) {
    let text = '';
    let offset = 0;
    const starts = withOffsets ? [] : null;
    const ends = withOffsets ? [] : null;
    for (const character of value) {
      const end = offset + character.length;
      const normalized = character.normalize('NFKD').toLowerCase().replace(marks, '').replace(invisible, '');
      if (withOffsets && !normalized && ends.length) ends[ends.length - 1] = end;
      for (const part of normalized) {
        const digit = part.codePointAt(0);
        let letter = equivalents[part] || part;
        if (digit >= 0x660 && digit <= 0x669) letter = String(digit - 0x660);
        if (digit >= 0x6f0 && digit <= 0x6f9) letter = String(digit - 0x6f0);
        if (/\s/u.test(letter)) {
          letter = ' ';
          if (text.endsWith(' ')) {
            if (withOffsets) ends[ends.length - 1] = end;
            continue;
          }
        }
        text += letter;
        if (!withOffsets) continue;
        for (let i = 0; i < letter.length; i++) {
          starts.push(offset);
          ends.push(end);
        }
      }
      offset = end;
    }
    return { text, starts, ends };
  }

  function matchOffsets(group, needle) {
    const matches = [];
    for (let from = 0; needle && from < group.text.length;) {
      const index = group.text.indexOf(needle, from);
      if (index < 0) break;
      from = index + needle.length;
      matches.push([group.starts[index], group.ends[from - 1]]);
    }
    return matches;
  }

  function outlineTree(headings) {
    const root = { level: 0, children: [] };
    const parents = [root];
    for (const heading of headings) {
      while (parents.length > 1 && parents.at(-1).level >= heading.level) parents.pop();
      const item = { ...heading, children: [] };
      parents.at(-1).children.push(item);
      parents.push(item);
    }
    return root.children;
  }

  function indexText(content) {
    const groups = [];
    let source = '';
    let nodes = [];
    const flush = () => {
      if (source.trim()) groups.push({ ...fold(source, true), nodes });
      source = '';
      nodes = [];
    };
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.length) {
          nodes.push({ node, offset: source.length });
          source += node.data;
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches('button, [hidden], [aria-hidden="true"], .katex-mathml, .diagram, .admonition-title, .missing-image, [data-text]')) return;
      const block = blockTags.has(node.tagName);
      if (block) flush();
      for (const child of node.childNodes) visit(child);
      if (block) flush();
    }
    visit(content);
    flush();
    return groups;
  }

  function textPosition(nodes, offset, end = false) {
    let left = 0;
    let right = nodes.length;
    while (left + 1 < right) {
      const middle = (left + right) >>> 1;
      if (nodes[middle].offset < offset || (!end && nodes[middle].offset === offset)) left = middle;
      else right = middle;
    }
    return [nodes[left].node, offset - nodes[left].offset];
  }

  function createNavigation(content, state, notify, t = (_key, fallback) => fallback) {
    const toolbar = document.getElementById('toolbar');
    const outline = document.getElementById('outline');
    const outlineToggle = document.getElementById('outline-toggle');
    const outlineList = document.getElementById('outline-list');
    const search = document.getElementById('reader-search');
    const searchToggle = document.getElementById('search-toggle');
    const searchInput = document.getElementById('search-input');
    const searchCount = document.getElementById('search-count');
    const searchPrevious = document.getElementById('search-prev');
    const searchNext = document.getElementById('search-next');
    let index = null;
    let matches = [];
    let result = -1;
    let searchTimer;
    let anchorFrame;
    let activeLink;
    let selectedSection;
    let sectionAnchors = [];
    const links = new Map();
    const headingNodes = new Map();
    const shellIds = new Set(Array.from(document.querySelectorAll('[id]'), (element) => element.id));
    const nativeHighlight = globalThis.CSS?.highlights && typeof Highlight === 'function';
    const narrow = matchMedia('(max-width: 760px)');

    function setOutline(open, focus = false) {
      outline.hidden = !open;
      outlineToggle.setAttribute('aria-expanded', String(open));
      state.setState({ ...state.getState(), outlineOpen: open });
      if (open && focus) (activeLink || outline.querySelector('a') || document.getElementById('outline-close')).focus();
      if (!open && focus) outlineToggle.focus();
    }

    function updateActiveSection() {
      anchorFrame = undefined;
      const threshold = toolbar.getBoundingClientRect().bottom + 36;
      let left = 0;
      let right = sectionAnchors.length;
      while (left < right) {
        const middle = (left + right) >>> 1;
        if (sectionAnchors[middle].element.getBoundingClientRect().top <= threshold) left = middle + 1;
        else right = middle;
      }
      if (selectedSection && Math.abs(window.scrollY - selectedSection.scrollY) > 1) selectedSection = undefined;
      showActiveLink(selectedSection?.link || links.get(sectionAnchors[left - 1]?.id));
    }

    function showActiveLink(next) {
      if (next === activeLink) return;
      activeLink?.removeAttribute('aria-current');
      activeLink = next;
      if (!next) return;
      next.setAttribute('aria-current', 'location');
      if (outline.hidden) return;
      const top = outline.getBoundingClientRect().top + outline.querySelector('.outline-header').offsetHeight;
      const bounds = next.getBoundingClientRect();
      if (bounds.top < top) outline.scrollTop -= top - bounds.top;
      if (bounds.bottom > outline.getBoundingClientRect().bottom) {
        outline.scrollTop += bounds.bottom - outline.getBoundingClientRect().bottom;
      }
    }

    function trackSection() {
      if (anchorFrame === undefined) anchorFrame = requestAnimationFrame(updateActiveSection);
    }

    function jumpTo(anchor, focus = false) {
      if (anchor === '') {
        window.scrollTo({ top: 0 });
        if (focus) content.focus({ preventScroll: true });
        return true;
      }
      const foldedAnchor = anchor.normalize('NFC').toLowerCase();
      const target = headingNodes.get(anchor) || headingNodes.get(foldedAnchor) ||
        content.querySelector('#' + CSS.escape(anchor)) || content.querySelector('#' + CSS.escape(foldedAnchor));
      if (!target || !content.contains(target)) {
        notify(t('headingMissing', 'Heading or reference not found.'));
        return false;
      }
      target.scrollIntoView({ block: 'start' });
      const link = links.get(headingNodes.has(anchor) ? anchor : foldedAnchor);
      if (link) {
        selectedSection = { link, scrollY: window.scrollY };
        showActiveLink(link);
      }
      if (focus) {
        if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      return true;
    }

    function addOutlineList(items, parent) {
      const list = document.createElement('ol');
      for (const item of items) {
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#' + encodeURIComponent(item.id);
        link.dir = 'auto';
        link.textContent = item.text || t('untitled', 'Untitled section');
        if (!item.text) link.dataset.untitled = '';
        links.set(item.id, link);
        row.append(link);
        if (item.children.length) addOutlineList(item.children, row);
        list.append(row);
      }
      parent.append(list);
    }

    function navigateResult(next, scroll = true) {
      result = (next + matches.length) % matches.length;
      const range = matches[result];
      if (nativeHighlight) {
        const selected = new Highlight(range);
        selected.priority = 1;
        CSS.highlights.set('reader-current', selected);
      }
      const formatter = new Intl.NumberFormat(document.documentElement.lang);
      searchCount.textContent = t('matchCount', '{current} / {total}')
        .replace('{current}', formatter.format(result + 1)).replace('{total}', formatter.format(matches.length));
      if (!scroll) return;
      const parent = range.startContainer.parentElement;
      let disclosure = parent.closest('details:not([open])');
      while (disclosure) {
        disclosure.open = true;
        disclosure = disclosure.parentElement.closest('details:not([open])');
      }
      if (!nativeHighlight) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      parent.closest('.table-scroll, pre')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const bounds = range.getBoundingClientRect();
      const top = toolbar.getBoundingClientRect().bottom;
      if (bounds.top < top + 12 || bounds.bottom > window.innerHeight - 12) {
        window.scrollBy({ top: bounds.top - top - Math.max(16, (window.innerHeight - top) / 3) });
      }
      const scroller = parent.closest('.table-scroll, pre');
      if (scroller) {
        const viewport = scroller.getBoundingClientRect();
        if (bounds.left < viewport.left || bounds.right > viewport.right) {
          scroller.scrollLeft += bounds.left - viewport.left - 12;
        }
      }
    }

    function find(scroll = true) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
      matches = [];
      result = -1;
      const needle = !search.hidden && fold(searchInput.value).text.trim();
      if (needle) {
        index ||= indexText(content);
        for (const group of index) {
          for (const [start, end] of matchOffsets(group, needle)) {
            const range = document.createRange();
            range.setStart(...textPosition(group.nodes, start));
            range.setEnd(...textPosition(group.nodes, end, true));
            matches.push(range);
          }
        }
      }
      if (nativeHighlight) {
        CSS.highlights.delete('reader-results');
        CSS.highlights.delete('reader-current');
        if (matches.length) {
          const highlight = new Highlight();
          for (const range of matches) highlight.add(range);
          CSS.highlights.set('reader-results', highlight);
        }
      }
      searchPrevious.disabled = searchNext.disabled = matches.length === 0;
      searchCount.textContent = needle ? t('noMatches', 'No matches') : '';
      if (matches.length) navigateResult(0, scroll);
    }

    function step(amount) {
      if (searchTimer !== undefined) {
        find();
        return;
      }
      if (matches.length) navigateResult(result + amount);
    }

    function setSearch(open) {
      search.hidden = !open;
      searchToggle.setAttribute('aria-expanded', String(open));
      if (open) {
        searchInput.focus();
        searchInput.select();
      } else {
        searchToggle.focus();
      }
      find(false);
    }

    outlineToggle.addEventListener('click', () => setOutline(outline.hidden, true));
    document.getElementById('outline-close').addEventListener('click', () => setOutline(false, true));
    outline.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (!link) return;
      event.preventDefault();
      if (narrow.matches) setOutline(false);
      jumpTo(decodeURIComponent(link.hash.slice(1)), true);
    });
    outline.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setOutline(false, true);
    });
    searchToggle.addEventListener('click', () => setSearch(search.hidden));
    document.getElementById('search-close').addEventListener('click', () => setSearch(false));
    searchPrevious.addEventListener('click', () => step(-1));
    searchNext.addEventListener('click', () => step(1));
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(find, 110);
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    });
    search.addEventListener('submit', (event) => event.preventDefault());
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSearch(false);
      }
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setSearch(true);
      }
    });
    window.addEventListener('scroll', trackSection, { passive: true });
    window.addEventListener('resize', trackSection, { passive: true });
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--toolbar-height', toolbar.offsetHeight + 'px');
      trackSection();
    }).observe(toolbar);
    new ResizeObserver(trackSection).observe(content);

    setOutline(Boolean(state.getState()?.outlineOpen));
    find(false);
    return {
      jumpTo,
      updateLanguage() {
        if (matches.length) navigateResult(result, false);
        else if (searchCount.textContent) searchCount.textContent = t('noMatches', 'No matches');
        if (!headingNodes.size) outlineList.textContent = t('noHeadings', 'No headings');
        for (const link of outlineList.querySelectorAll('[data-untitled]')) link.textContent = t('untitled', 'Untitled section');
      },
      refresh(headings) {
        index = null;
        links.clear();
        activeLink = undefined;
        outlineList.replaceChildren();
        headingNodes.clear();
        selectedSection = undefined;
        sectionAnchors = [];
        for (const { id } of headings) {
          const element = content.querySelector('#' + CSS.escape(id));
          if (!element) continue;
          if (shellIds.has(id)) element.id = 'md-reader-heading:' + id;
          headingNodes.set(id, element);
          sectionAnchors.push({ id, element });
        }
        if (headings.length) addOutlineList(outlineTree(headings), outlineList);
        else outlineList.textContent = t('noHeadings', 'No headings');
        find(false);
        trackSection();
      },
    };
  }

  function createFiles(state, t) {
    const sidebar = document.getElementById('outline');
    const toggle = document.getElementById('files-toggle');
    const panel = document.getElementById('files-panel');
    const outline = document.getElementById('outline-list');
    const list = document.getElementById('files-list');
    const path = document.getElementById('files-breadcrumb');
    const back = document.getElementById('files-back');
    const forward = document.getElementById('files-forward');
    const locate = document.getElementById('files-locate');
    const choose = document.getElementById('files-choose');
    let mode = 'linked';
    let request = 0;
    let response;
    let pendingCrumb;
    let sessionId = null;
    let generation = 0;
    let navigating = false;
    let refreshPending = false;

    function clear() {
      refreshPending = false;
      response = undefined;
      request++;
      navigating = false;
      list.inert = path.inert = false;
      list.textContent = '';
      path.textContent = '';
      back.disabled = forward.disabled = locate.disabled = true;
    }

    function send(action, id) {
      if ((!sessionId && action !== 'list') || (navigating && action !== 'hide')) return;
      const context = sessionId ? { sessionId, generation } : {};
      if (action === 'hide') {
        refreshPending = false;
        navigating = false;
        list.inert = path.inert = false;
      }
      if (['open', 'back', 'forward'].includes(action)) {
        navigating = true;
        list.inert = path.inert = true;
        back.disabled = forward.disabled = true;
      }
      state.postMessage({ type: 'fileTree', action, id, mode, request: ++request, ...context });
    }

    function updateLabels(open) {
      const title = document.querySelector('#sidebar-heading [data-text]');
      const close = document.getElementById('outline-close');
      title.dataset.text = open ? 'files' : 'onPage';
      sidebar.dataset.label = open ? 'fileNavigation' : 'outlineAria';
      close.dataset.label = open ? 'closeFiles' : 'closeOutline';
      title.textContent = t(title.dataset.text, open ? 'Files' : 'On this page');
      sidebar.setAttribute('aria-label', t(sidebar.dataset.label, open ? 'File navigation' : 'Document outline'));
      close.setAttribute('aria-label', t(close.dataset.label, open ? 'Close file navigation' : 'Close outline'));
    }

    function setOpen(open) {
      updateLabels(open);
      panel.hidden = !open;
      outline.hidden = open;
      toggle.setAttribute('aria-expanded', String(open));
      document.getElementById('outline-toggle').setAttribute('aria-expanded', String(!open && !sidebar.hidden));
      if (open) {
        sidebar.hidden = false;
        if (!response) list.textContent = t('loading', 'Loading…');
        send('list');
      }
    }

    function caption(key, fallback, parent) {
      const item = document.createElement('li');
      item.textContent = t(key, fallback);
      parent.append(item);
    }

    function addNode(node, parent, root = false) {
      const item = document.createElement('li');
      const row = document.createElement('div');
      const button = document.createElement('button');
      row.className = 'file-row';
      item.append(row);
      if (node.expandable && !root && !node.folder) {
        const disclosure = document.createElement('button');
        disclosure.type = 'button';
        disclosure.textContent = node.open ? '−' : '+';
        disclosure.dataset.action = 'expand';
        disclosure.dataset.id = node.id;
        disclosure.setAttribute('aria-expanded', String(node.open));
        disclosure.setAttribute('aria-label', t('expand', 'Expand {name}').replace('{name}', node.label));
        row.append(disclosure);
      }
      button.type = 'button';
      button.dataset.id = node.id;
      button.dataset.action = node.folder ? 'expand' : 'open';
      if (node.folder) button.setAttribute('aria-expanded', String(node.open));
      const name = document.createElement('bdi');
      name.textContent = node.label;
      button.append(name);
      if (node.path && node.path !== node.label) {
        const location = document.createElement('small');
        location.dir = 'ltr';
        location.textContent = node.path;
        button.append(location);
      }
      if (node.active && !node.folder) button.setAttribute('aria-current', 'page');
      if (node.blocked || (node.folder && (!node.expandable || root))) button.disabled = true;
      if (node.blocked || node.loop) {
        const info = document.createElement('small');
        info.textContent = node.blocked ? t('treeUnavailable', 'File or folder unavailable') : t('treeCycle', 'Already in this branch');
        button.append(info);
      }
      row.append(button);
      if (node.children) {
        const sublist = document.createElement('ul');
        for (const child of node.children) addNode(child, sublist);
        if (node.more) {
          const more = document.createElement('li');
          const next = document.createElement('button');
          next.type = 'button';
          next.dataset.action = 'more';
          next.dataset.id = node.id;
          next.textContent = t('treeMore', 'Show more');
          more.append(next);
          sublist.append(more);
        }
        if (node.failed) caption('treeUnavailable', 'File or folder unavailable', sublist);
        else if (node.truncated) caption('treeTruncated', 'Branch limit reached. Refresh to start again.', sublist);
        if (node.sourceLimited) caption('treeSourceLimited', 'Only the first 384 KiB and up to 900 Markdown links were read.', sublist);
        if (!node.failed && !node.more && !node.truncated && !node.sourceLimited && !node.children.length) {
          caption('treeEmpty', 'No Markdown items', sublist);
        }
        item.append(sublist);
      }
      parent.append(item);
    }

    function show(data) {
      if (!data || panel.hidden) return;
      const active = list.contains(document.activeElement) ? document.activeElement.dataset : null;
      const body = document.createElement('ul');
      if (data.root) addNode(data.root, body, true);
      else caption('treeUnavailable', 'File or folder unavailable', body);
      list.replaceChildren(body);
      if (active?.id) list.querySelector('button[data-id="' + active.id + '"][data-action="' + active.action + '"]')?.focus();
      path.textContent = data.crumbs?.length ? '' : data.breadcrumb || '';
      for (const [index, crumb] of (data.crumbs || []).entries()) {
        if (index > 0) {
          const sep = document.createElement('span');
          sep.className = 'breadcrumb-sep';
          sep.setAttribute('aria-hidden', 'true');
          sep.textContent = '/';
          path.append(sep);
        }
        const last = index === data.crumbs.length - 1;
        const part = document.createElement(last ? 'bdi' : 'button');
        part.textContent = crumb;
        if (last) {
          part.className = 'breadcrumb-current';
          part.setAttribute('aria-current', 'page');
        } else {
          part.className = 'breadcrumb-ancestor';
          part.type = 'button';
          part.dataset.depth = String(index);
        }
        path.append(part);
      }
      back.disabled = !data.back;
      forward.disabled = !data.forward;
      locate.disabled = !data.root;
    }

    toggle.addEventListener('click', () => {
      if (panel.hidden) {
        setOpen(true);
        panel.querySelector('select').focus();
      } else {
        setOpen(false);
        sidebar.hidden = true;
        document.getElementById('outline-toggle').setAttribute('aria-expanded', 'false');
        send('hide');
      }
    });
    document.getElementById('outline-toggle').addEventListener('click', () => {
      if (panel.hidden) return;
      setOpen(false);
      sidebar.hidden = true;
      send('hide');
    }, { capture: true });
    document.getElementById('outline-close').addEventListener('click', () => {
      if (panel.hidden) return;
      setOpen(false);
      send('hide');
    }, { capture: true });
    sidebar.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || panel.hidden) return;
      event.stopImmediatePropagation();
      setOpen(false);
      sidebar.hidden = true;
      document.getElementById('outline-toggle').setAttribute('aria-expanded', 'false');
      toggle.focus();
      send('hide');
    }, true);
    path.addEventListener('click', (event) => {
      const crumb = event.target.closest('button[data-depth]');
      if (!crumb) return;
      if (mode === 'folder') send('locate', crumb.dataset.depth);
      else {
        pendingCrumb = crumb.dataset.depth;
        state.postMessage({ type: 'setPreferences', value: { fileNavigation: 'folder' } });
      }
    });
    list.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (button) send(button.dataset.action, button.dataset.id);
    });
    document.getElementById('files-refresh').addEventListener('click', () => send('refresh'));
    back.addEventListener('click', () => send('back'));
    forward.addEventListener('click', () => send('forward'));
    locate.addEventListener('click', () => send('locate'));
    choose?.addEventListener('click', () => {
      if (sessionId) state.postMessage({ type: 'chooseTreeFolder', sessionId, generation });
    });
    return {
      change(next, context, refresh) {
        const modeChanged = Boolean(next && mode !== next);
        if (next) mode = next;
        locate.hidden = mode !== 'folder';
        if (choose) choose.hidden = locate.hidden;
        const contextChanged = context && (sessionId !== context.sessionId || generation !== context.generation);
        if (contextChanged) {
          sessionId = context.sessionId;
          generation = context.generation;
          pendingCrumb = undefined;
          clear();
          if (context.fileNavigationOpen) setOpen(true);
          else if (!panel.hidden) {
            setOpen(false);
            sidebar.hidden = true;
            document.getElementById('outline-toggle').setAttribute('aria-expanded', 'false');
          }
        } else if (modeChanged || refresh === 'resync') {
          const crumb = pendingCrumb;
          pendingCrumb = undefined;
          clear();
          if (!panel.hidden) send(mode === 'folder' && crumb !== undefined ? 'locate' : 'list', crumb);
        } else if (refresh === 'update' && !panel.hidden) {
          if (navigating) refreshPending = true;
          else send('list');
        }
      },
      apply(data) {
        if (data.request !== request || data.sessionId !== sessionId || data.generation !== generation) return;
        navigating = false;
        list.inert = path.inert = false;
        response = data;
        show(response);
        if (refreshPending) {
          refreshPending = false;
          if (!panel.hidden) send('list');
        }
      },
      updateLanguage() { show(response); },
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { fold, matchOffsets, outlineTree };
  } else {
    globalThis.MdReaderNavigation = { createNavigation, createFiles };
  }
})();
