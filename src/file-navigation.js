'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { contained, localPaths } = require('./resources');
const { classifyLink, splitLink, isMarkdown } = require('./policy');

const MAX_DEPTH = 12;
const MAX_NODES = 1200;
const MAX_BRANCH = 80;
const MAX_READ = 900;
const MAX_HISTORY = 80;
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
    if (!metadata.isFile()) return '';
    const buffer = Buffer.alloc(Math.min(metadata.size, MAX_LINK_SOURCE));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

class FileNavigation {
  constructor(root, read, parse, documentRoot = () => root) {
    this.root = root;
    this.folder = root;
    this.read = read;
    this.parse = parse;
    this.documentRoot = documentRoot;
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
  }

  get current() { return this.history[this.index]; }

  step(delta) {
    const index = this.index + delta;
    const entry = this.history[index];
    return entry && this.target(entry) ? { ...entry, index } : null;
  }

  target(entry) {
    return entry && (safePath(this.root, entry.file) || (this.folder !== this.root && safePath(this.folder, entry.file)));
  }

  choose(folder) {
    const root = canonicalRoot(folder);
    if (!root) return false;
    this.folder = root;
    this.trees.delete('folder');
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
      if (documents.length >= MAX_LINKED_ROOTS) this.trees.delete(documents[0]);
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
    const seen = new Set();
    const text = await this.read(node.file);
    if (!this.target(node)) return [];
    const candidates = this.parse(text.slice(0, MAX_LINK_SOURCE));
    const children = [];
    for (const { href, label } of candidates.slice(0, MAX_READ)) {
      if (classifyLink(href) !== 'relative') continue;
      const { file, fragment } = splitLink(href);
      if (!isMarkdown(file)) continue;
      const target = resolve(href);
      const valid = isMarkdown(target) && this.target({ file: target });
      const key = JSON.stringify([target || file, fragment]);
      if (seen.has(key) || (target === node.file && fragment)) continue;
      seen.add(key);
      children.push({
        file: valid || undefined, displayPath: file, label: label || file,
        fragment, blocked: !valid, loop: ancestors.has(target),
      });
      if (children.length > MAX_BRANCH) break;
    }
    return children;
  }

  async folders(node) {
    if (!safePath(this.folder, node.file, true)) return [];
    const entries = [];
    const directory = await fs.promises.opendir(node.file);
    let visited = 0;
    for await (const entry of directory) {
      if (++visited > MAX_READ) break;
      if (entry.isSymbolicLink() || ignored.has(entry.name.toLowerCase())) continue;
      const folder = entry.isDirectory();
      if (!folder && !(entry.isFile() && isMarkdown(entry.name))) continue;
      entries.push({ file: path.join(node.file, entry.name), label: entry.name, folder });
    }
    const sort = new Intl.Collator(undefined, { numeric: true });
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || sort.compare(a.label, b.label));
    if (visited > MAX_READ) node.limited = true;
    return entries;
  }

  invalidate(tree, node) {
    const forget = (entry) => {
      for (const child of entry.children || []) forget(child);
      tree.nodes.delete(entry.id);
    };
    for (const child of node.children || []) forget(child);
    node.children = undefined;
    node.loading = undefined;
    node.limited = node.failed = false;
  }

  documentChanged(file) {
    for (const [key, tree] of this.trees) {
      if (key === 'folder') continue;
      for (const node of tree.nodes.values()) {
        if (node.file === file) this.invalidate(tree, node);
      }
    }
  }

  async expand(tree, node) {
    if (!node || !node.file || node.loop || node.depth >= MAX_DEPTH) return;
    node.open = true;
    if (node.folder) {
      if (!safePath(this.folder, node.file, true)) return;
      const stamp = (await fs.promises.stat(node.file).catch(() => null))?.mtimeMs;
      if (node.children && stamp !== node.stamp) this.invalidate(tree, node);
      node.stamp = stamp;
    }
    if (node.children) return;
    if (!node.loading) {
      const pending = (async () => {
        const items = await (node.folder ? this.folders(node) : this.links(node));
        if (node.loading !== pending) return;
        const count = Math.min(MAX_BRANCH, MAX_NODES - tree.nodes.size);
        node.limited ||= items.length > count;
        node.children = items.slice(0, count).map((child) =>
          this.node(tree, { ...child, depth: node.depth + 1, parent: node }));
      })().catch(() => {
        if (node.loading === pending) { node.failed = true; node.children = []; }
      });
      node.loading = pending;
    }
    await node.loading;
  }

  async list(mode, action, id) {
    if (action === 'refresh') this.trees.delete(this.treeKey(mode));
    const tree = this.tree(mode);
    const root = tree.root;
    await this.expand(tree, root);
    const node = tree.nodes.get(id);
    if (action === 'expand' && node && node !== root) {
      if (node.open) node.open = false;
      else await this.expand(tree, node);
    }
    if (action === 'locate' && mode === 'folder' && this.current && contained(this.folder, this.current.file)) {
      const count = id === undefined ? MAX_DEPTH : Math.min(MAX_DEPTH, Number(id));
      const parts = path.relative(this.folder, this.current.file).split(path.sep).slice(0, count);
      let branch = root;
      for (const part of parts) {
        const child = branch.children?.find((entry) => entry.folder && entry.label === part);
        if (!child) break;
        await this.expand(tree, child);
        branch = child;
      }
    }
    const current = this.current?.file;
    const relative = (file) => path.relative(this.folder && contained(this.folder, file) ? this.folder : this.root, file);
    const serialize = (entry) => ({
      id: entry.id, label: entry.label,
      path: entry.file ? relative(entry.file) || entry.label : entry.displayPath,
      open: entry.open, folder: entry.folder, loop: entry.loop, blocked: entry.blocked,
      limited: entry.limited, failed: entry.failed,
      expandable: Boolean(entry.file) && !entry.loop && entry.depth < MAX_DEPTH && (entry.folder || mode === 'linked'),
      active: current === entry.file,
      children: entry.open ? entry.children?.map(serialize) : undefined,
    });
    return {
      root: root.file ? serialize(root) : null,
      back: this.index > 0, forward: this.index < this.history.length - 1,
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

module.exports = { FileNavigation, canonicalRoot, readLinkSource, MAX_LINK_SOURCE };
