'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { contained, localPaths } = require('./resources');
const { classifyLink, splitLink, isMarkdown } = require('./policy');

const MAX_DEPTH = 12;
const MAX_NODES = 1200;
const MAX_BRANCH = 80;
const MAX_READ = 900;
const MAX_HISTORY = 80;
const MAX_CURSORS = 8;
const MAX_LINKED_ROOTS = 4;
const MAX_LINK_SOURCE = 384 * 1024;
const ignored = new Set(['.git', 'node_modules']);

function safePath(root, candidate, directory = false) {
  if (!root || !candidate || !contained(root, candidate) || /^(?:\\\\|\/\/)/.test(candidate)) return null;
  try {
    // Recheck the named root and path on every operation. A renamed root or a
    // junction/symlink must not retarget a previously issued tree identifier.
    if (fs.realpathSync(root) !== root || fs.realpathSync(candidate) !== candidate) return null;
    const metadata = fs.statSync(candidate);
    return (directory ? metadata.isDirectory() : isMarkdown(candidate) && metadata.isFile()) ? candidate : null;
  } catch {
    return null;
  }
}

function canonicalRoot(candidate) {
  if (!candidate || /^(?:\\\\|\/\/)/.test(candidate)) return null;
  try {
    const root = fs.realpathSync(candidate);
    return safePath(root, root, true);
  } catch {
    return null;
  }
}

async function readLinkSource(file) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) return { text: '', truncated: false };
    const buffer = Buffer.alloc(Math.min(metadata.size, MAX_LINK_SOURCE));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return { text: buffer.subarray(0, bytesRead).toString('utf8'), truncated: metadata.size > bytesRead };
  } finally {
    await handle.close();
  }
}

function boundedLinkSource(text) {
  const bytes = Buffer.from(text.slice(0, MAX_LINK_SOURCE), 'utf8');
  return {
    text: bytes.subarray(0, MAX_LINK_SOURCE).toString('utf8'),
    truncated: text.length > MAX_LINK_SOURCE || bytes.length > MAX_LINK_SOURCE,
  };
}

class FileNavigation {
  constructor(root, read, parse, documentRoot = () => root, sourceVersion) {
    this.sessionId = randomUUID();
    this.generation = 0;
    this.cursors = new Set();
    this.root = root;
    this.folder = root;
    this.read = read;
    this.parse = parse;
    this.documentRoot = documentRoot;
    this.sourceVersion = sourceVersion;
    this.closed = false;
    this.history = [];
    this.index = -1;
    this.sequence = 0;
    this.trees = new Map();
  }

  record(file, fragment = '') {
    if (this.current?.file === file && this.current.fragment === fragment) return;
    this.history.splice(this.index + 1, Infinity, { file, fragment });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.index = this.history.length - 1;
    this.generation++;
  }

  context() {
    return { sessionId: this.sessionId, generation: this.generation, fileNavigationOpen: Boolean(this.visible) };
  }

  matches({ sessionId, generation }) {
    return !this.closed && this.sessionId === sessionId && this.generation === generation;
  }

  position(index) {
    if (this.index === index) return;
    this.index = index;
    this.generation++;
  }

  activate(file) {
    if (this.current?.file === file) return;
    const index = this.history.findLastIndex((entry) => entry.file === file);
    if (index >= 0) this.position(index);
    else this.record(file);
  }

  get current() { return this.history[this.index]; }

  step(delta) {
    if (delta !== -1 && delta !== 1) return null;
    for (let index = this.index + delta; index >= 0 && index < this.history.length; index += delta) {
      const entry = this.history[index];
      if (this.target(entry)) return { ...entry, index };
    }
    return null;
  }

  target(entry) {
    return entry && (safePath(this.root, entry.file) || (this.folder !== this.root && safePath(this.folder, entry.file)));
  }

  choose(folder) {
    const root = canonicalRoot(folder);
    if (!root) return false;
    this.folder = root;
    this.discard('folder');
    this.generation++;
    return true;
  }

  treeKey(mode) {
    return mode === 'folder' ? 'folder' : this.current?.file;
  }

  tree(mode) {
    const key = this.treeKey(mode);
    const existing = this.trees.get(key);
    if (existing) {
      this.trees.delete(key);
      this.trees.set(key, existing);
      return existing;
    }
    const folder = mode === 'folder';
    if (!folder) {
      const documents = [...this.trees.keys()].filter((key) => key !== 'folder');
      if (documents.length >= MAX_LINKED_ROOTS) this.discard(documents[0]);
    }
    const tree = { nodes: new Map() };
    const file = folder ? this.folder : this.current?.file;
    tree.root = this.node(tree, { file, depth: 0, folder, label: path.basename(file || '') });
    this.trees.set(key, tree);
    return tree;
  }

  node(tree, data) {
    const node = { ...data, id: String(++this.sequence), open: false };
    tree.nodes.set(node.id, node);
    return node;
  }

  async links(node) {
    if (!this.target(node)) return [];
    const resolve = localPaths(path.dirname(node.file), this.documentRoot(node.file));
    const ancestors = new Set();
    for (let parent = node; parent; parent = parent.parent) ancestors.add(parent.file);
    const seen = new Set(node.children.map((child) => child.linkKey));
    const { text, truncated } = await this.read(node.file);
    if (!this.target(node)) return [];
    const candidates = this.parse(text);
    node.sourceLimited = truncated || candidates.length >= MAX_READ;
    const children = [];
    while (node.offset < candidates.length && children.length < MAX_BRANCH) {
      const { href, label } = candidates[node.offset++];
      if (classifyLink(href) !== 'relative') continue;
      const { file, fragment } = splitLink(href);
      if (!isMarkdown(file)) continue;
      const target = resolve(href);
      const valid = isMarkdown(target) && this.target({ file: target });
      const linkKey = JSON.stringify([target || file, fragment]);
      if (seen.has(linkKey) || (target === node.file && fragment)) continue;
      seen.add(linkKey);
      children.push({
        file: valid || undefined, displayPath: file, label: label || file,
        fragment, linkKey, blocked: !valid, loop: ancestors.has(target),
      });
    }
    node.more = node.offset < candidates.length;
    return children;
  }

  closeCursor(node) {
    const cursor = node.cursor;
    if (!cursor) return;
    node.cursor = undefined;
    this.cursors.delete(node);
    void cursor.close().catch(() => {});
  }

  async folders(node) {
    if (!safePath(this.folder, node.file, true)) return [];
    if (!node.cursor) {
      if (this.cursors.size >= MAX_CURSORS) {
        const oldest = [...this.cursors].find((entry) => !entry.loading);
        if (!oldest) { node.more = true; return []; }
        this.closeCursor(oldest);
        oldest.more = false;
        oldest.truncated = true;
      }
      this.cursors.add(node);
      try {
        const cursor = await fs.promises.opendir(node.file);
        if (this.closed || node.removed) {
          await cursor.close();
          this.cursors.delete(node);
          return [];
        }
        node.cursor = cursor;
      } catch (error) {
        this.cursors.delete(node);
        throw error;
      }
    }
    const cursor = node.cursor;
    const entries = [];
    const included = new Set(node.children.map((child) => child.label));
    for (let visited = 0; visited < MAX_READ && entries.length < MAX_BRANCH; visited++) {
      const entry = await cursor.read();
      if (!entry) {
        node.more = false;
        this.closeCursor(node);
        break;
      }
      node.more = true;
      if (entry.isSymbolicLink() || ignored.has(entry.name.toLowerCase()) || included.has(entry.name)) continue;
      const folder = entry.isDirectory();
      if (!folder && !(entry.isFile() && isMarkdown(entry.name))) continue;
      entries.push({ file: path.join(node.file, entry.name), label: entry.name, folder });
    }
    const sort = new Intl.Collator(undefined, { numeric: true });
    return entries.sort((a, b) => Number(b.folder) - Number(a.folder) || sort.compare(a.label, b.label));
  }

  forget(tree, entry) {
    entry.removed = true;
    this.closeCursor(entry);
    for (const child of entry.children || []) this.forget(tree, child);
    tree.nodes.delete(entry.id);
  }

  discard(key) {
    const tree = this.trees.get(key);
    if (tree) this.forget(tree, tree.root);
    this.trees.delete(key);
  }

  dispose() {
    this.closed = true;
    for (const key of this.trees.keys()) this.discard(key);
    for (const node of this.cursors) this.closeCursor(node);
  }

  async expand(tree, node, more = false) {
    if (!node || !node.file || node.loop || node.depth >= MAX_DEPTH || node.removed) return;
    node.open = true;
    if (node.loading) return node.loading;
    const pending = this.loadBranch(tree, node, more).catch(() => {
      if (!node.removed) {
        this.closeCursor(node);
        node.failed = true;
        node.more = false;
        node.children ||= [];
      }
    });
    node.loading = pending;
    try {
      await pending;
    } finally {
      node.loading = undefined;
    }
  }

  async loadBranch(tree, node, more) {
    const file = node.folder ? safePath(this.folder, node.file, true) : this.target(node);
    const metadata = file && await fs.promises.stat(file).catch(() => null);
    const version = (metadata && (node.folder ? null : this.sourceVersion?.(file))) ??
      (metadata ? 'disk:' + metadata.mtimeMs + ':' + metadata.ctimeMs + ':' + metadata.size : null);
    if (node.removed) return;
    if (node.children && version !== node.version) {
      this.closeCursor(node);
      for (const child of node.children) this.forget(tree, child);
      node.children = undefined;
    }
    const first = !node.children;
    if (first) {
      node.offset = 0;
      node.children = [];
      node.failed = !metadata;
      node.sourceLimited = node.truncated = node.more = false;
      node.version = version;
    }
    if (!metadata || (!first && !(more && node.more))) return;
    const children = await (node.folder ? this.folders(node) : this.links(node));
    if (node.removed) return;
    const available = MAX_NODES - tree.nodes.size;
    if (children.length > available || (node.more && children.length === available)) {
      node.truncated = true;
      node.more = false;
      this.closeCursor(node);
    }
    node.children.push(...children.slice(0, available).map((child) =>
      this.node(tree, { ...child, depth: node.depth + 1, parent: node })));
  }

  async locate(tree, count) {
    if (!this.current || !contained(this.folder, this.current.file)) return;
    const parts = path.relative(this.folder, this.current.file).split(path.sep).slice(0, count);
    let branch = tree.root;
    for (const [index, part] of parts.entries()) {
      if (this.closed || tree.root.removed || ignored.has(part.toLowerCase())) break;
      const file = path.join(branch.file, part);
      const folder = index !== parts.length - 1 || file !== this.current.file;
      if (!safePath(this.folder, file, folder)) break;
      let child = branch.children.find((entry) => entry.file === file);
      if (!child) {
        if (tree.nodes.size >= MAX_NODES) {
          const replace = branch.children.findLastIndex((entry) => !entry.open);
          if (replace < 0) break;
          const [old] = branch.children.splice(replace, 1);
          this.forget(tree, old);
          branch.truncated = true;
        }
        child = this.node(tree, { file, label: part, folder, depth: branch.depth + 1, parent: branch });
        branch.children.unshift(child);
      }
      if (!folder) break;
      await this.expand(tree, child);
      if (!child.children) break;
      branch = child;
    }
  }

  async list(mode, action, id) {
    const generation = this.generation;
    if (action === 'refresh') this.discard(this.treeKey(mode));
    const tree = this.tree(mode);
    const root = tree.root;
    await this.expand(tree, root);
    if (this.closed || root.removed || generation !== this.generation) return null;
    const node = tree.nodes.get(id);
    if (action === 'expand' && node && node !== root) {
      if (node.open) node.open = false;
      else await this.expand(tree, node);
    }
    if (action === 'more' && node?.open) await this.expand(tree, node, true);
    if (action === 'locate' && mode === 'folder' && root.children) {
      await this.locate(tree, id === undefined ? MAX_DEPTH : Math.min(MAX_DEPTH, Number(id)));
    }
    if (this.closed || root.removed || generation !== this.generation) return null;
    const current = this.current?.file;
    const relative = (file) => path.relative(this.folder && contained(this.folder, file) ? this.folder : this.root, file);
    const serialize = (entry) => ({
      id: entry.id, label: entry.label,
      path: entry.file ? relative(entry.file) || entry.label : entry.displayPath,
      open: entry.open, folder: entry.folder, loop: entry.loop, blocked: entry.blocked,
      limited: entry.more || entry.truncated || entry.sourceLimited, more: entry.more,
      truncated: entry.truncated, sourceLimited: entry.sourceLimited, failed: entry.failed,
      expandable: Boolean(entry.file) && !entry.loop && entry.depth < MAX_DEPTH && (entry.folder || mode === 'linked'),
      active: current === entry.file,
      children: entry.open ? entry.children?.map(serialize) : undefined,
    });
    return {
      ...this.context(),
      root: root.file ? serialize(root) : null,
      back: Boolean(this.step(-1)), forward: Boolean(this.step(1)),
      breadcrumb: current ? relative(current) : '',
      crumbs: current && this.folder && contained(this.folder, current) ? [
        path.basename(this.folder) || this.folder,
        ...path.relative(this.folder, current).split(path.sep),
      ] : [],

    };
  }

  open(mode, id) {
    const node = this.trees.get(this.treeKey(mode))?.nodes.get(id);
    const file = !node?.folder && this.target(node);
    return file ? { file, fragment: node.fragment || '' } : null;
  }
}

module.exports = { FileNavigation, canonicalRoot, readLinkSource, boundedLinkSource, MAX_LINK_SOURCE };
