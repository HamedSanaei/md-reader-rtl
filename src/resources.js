'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isRasterPath, classifyLink, splitLink } = require('./policy');

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function localPaths(directory, workspace) {
  const root = workspace || directory;
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
    if (process.platform === 'win32' && realRoot.startsWith('\\\\')) return () => null;
  } catch {
    return () => null;
  }
  return function resolve(href, image = false) {
    if (image ? !isRasterPath(href) : classifyLink(href) !== 'relative') return null;
    const resolved = path.resolve(directory, splitLink(href).file);
    if (!contained(root, resolved)) return null;
    try {
      const canonical = fs.realpathSync(resolved);
      if (!contained(realRoot, canonical) || !fs.statSync(canonical).isFile()) return null;
      if (image && !isRasterPath(encodeURIComponent(path.basename(canonical)))) return null;
      return canonical;
    } catch {
      return null;
    }
  };
}

module.exports = { contained, localPaths };
