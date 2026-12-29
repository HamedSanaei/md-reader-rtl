'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { TextDecoder } = require('node:util');
const { applicableChange, MAX_EDIT_LENGTH, normalizeSource, physicalOffset } = require('../../src/editing');
const { MARKDOWN_FILE, validateLocalMarkdownFile } = require('./security');

const MAX_FILE_BYTES = MAX_EDIT_LENGTH * 4 + 3;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readFile(file) {
  if (validateLocalMarkdownFile(file) !== file) throw new Error('Unapproved file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES || validateLocalMarkdownFile(file) !== file ||
        !sameStat(stat, fs.statSync(file))) throw new Error('Unsupported or changed file');
    // Use a bounded read even if another process grows the file while it is open.
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!read) break;
      offset += read;
    }
    const after = fs.fstatSync(fd);
    if (offset !== stat.size || !sameStat(stat, after) || !sameStat(stat, fs.statSync(file)) ||
        validateLocalMarkdownFile(file) !== file) throw new Error('File changed during read');
    return { stat, bytes: bytes.subarray(0, offset) };
  } finally {
    fs.closeSync(fd);
  }
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameStat(left, right) {
  return sameIdentity(left, right) && left.mode === right.mode &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs && left.size === right.size;
}

function sameFile(left, right) {
  return sameStat(left.stat, right.stat) && left.bytes.equals(right.bytes);
}

function decode(bytes) {
  const bom = bytes.subarray(0, BOM.length).equals(BOM);
  const raw = decoder.decode(bom ? bytes.subarray(BOM.length) : bytes);
  if (raw.includes('\0') || normalizeSource(raw).length > MAX_EDIT_LENGTH) throw new Error('Unsupported file');
  return { bom, raw, newline: /\r\n|\n|\r/.exec(raw)?.[0] || '\n' };
}

function saveTarget(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[/\\]{2}/.test(file) ||
      !MARKDOWN_FILE.test(file) || /[:\u0000-\u001f]/.test(path.basename(file))) throw new Error('Invalid save target');
  const directory = path.dirname(path.resolve(file));
  if (fs.realpathSync(directory) !== directory) throw new Error('Save directory changed');
  return path.join(directory, path.basename(file));
}

function replaceFile(destination, bytes, expected, mode) {
  const directory = path.dirname(destination);
  if (fs.realpathSync(directory) !== directory) throw new Error('Save directory changed');
  const temporary = path.join(directory, '.md-reader-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    let identity;
    try {
      fs.writeFileSync(fd, bytes);
      if (mode !== undefined && process.platform !== 'win32') fs.fchmodSync(fd, mode & 0o777);
      fs.fsyncSync(fd);
      identity = fs.fstatSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.realpathSync(directory) !== directory) throw new Error('Save directory changed');
    if (expected) {
      if (!sameFile(readFile(destination), expected)) throw new Error('File changed before save');
      fs.renameSync(temporary, destination);
    } else {
      fs.linkSync(temporary, destination);
    }
    const saved = readFile(destination);
    if (!sameIdentity(saved.stat, identity) || !saved.bytes.equals(bytes)) throw new Error('File changed after save');
    return saved;
  } finally {
    try {
      if (fs.realpathSync(directory) === directory) fs.unlinkSync(temporary);
    } catch {}
  }
}

class EditSession {
  constructor(file) {
    this.file = file;
    this.id = randomUUID();
    this.revision = 0;
    this.conflict = false;
    this.baseline = readFile(file);
    Object.assign(this, decode(this.baseline.bytes));
    this.baselineRaw = this.raw;
    this.baselineText = normalizeSource(this.raw);
  }

  get text() { return normalizeSource(this.raw); }
  get bytes() { return Buffer.from((this.bom ? '\uFEFF' : '') + this.raw); }
  get dirty() { return this.raw !== this.baselineRaw; }

  edit(revision, change) {
    const current = this.text;
    if (this.revision !== revision || !applicableChange(current, change)) return false;
    const start = physicalOffset(this.raw, change.start);
    const end = physicalOffset(this.raw, change.end);
    const existingEndings = this.raw.slice(start, end).match(/\r\n|\r|\n/g) ?? [];
    let line = 0;
    const replacement = change.text.replace(/\n/g, () => existingEndings[line++] || this.newline);
    this.raw = this.raw.slice(0, start) + replacement + this.raw.slice(end);
    // A return to the saved logical text also restores line endings removed by an earlier edit.
    if (current.length - (change.end - change.start) + change.text.length === this.baselineText.length &&
        this.raw !== this.baselineRaw && this.text === this.baselineText) this.raw = this.baselineRaw;
    this.revision++;
    return true;
  }

  refresh() {
    try {
      const current = readFile(this.file);
      if (sameFile(this.baseline, current)) {
        this.conflict = false;
        return false;
      }
      if (!this.dirty && sameIdentity(this.baseline.stat, current.stat)) {
        this.reload(current);
        return true;
      }
    } catch {}
    this.conflict = true;
    return false;
  }

  reload(current = readFile(this.file)) {
    Object.assign(this, decode(current.bytes));
    this.baselineRaw = this.raw;
    this.baselineText = normalizeSource(this.raw);
    this.baseline = current;
    this.revision++;
    this.conflict = false;
  }

  save() {
    this.refresh();
    if (this.conflict) throw new Error('External modification');
    if (!this.dirty) return;
    this.baseline = replaceFile(this.file, this.bytes, this.baseline, this.baseline.stat.mode);
    this.baselineRaw = this.raw;
    this.baselineText = normalizeSource(this.raw);
  }

  saveAs(file, isAlreadyOpen) {
    const destination = saveTarget(file);
    if (path.relative(this.file, destination) === '' || isAlreadyOpen(destination)) {
      throw new Error('Save As requires a separate file');
    }
    // linkSync fails with EEXIST for any pre-existing directory entry, including symlinks.
    replaceFile(destination, this.bytes, null, this.baseline.stat.mode);
    return destination;
  }
}

module.exports = { EditSession };
