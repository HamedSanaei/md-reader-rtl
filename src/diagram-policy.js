'use strict';

const DIAGRAM_IMAGE_PREFIX = 'data:image/svg+xml;base64,';
const MAX_DIAGRAM_IMAGE_LENGTH = 1_500_000;
const MAX_DIAGRAM_SOURCE_LENGTH = 40_000;

function diagramSourceError(source) {
  if (source.length > MAX_DIAGRAM_SOURCE_LENGTH) return 'This diagram exceeds the Mermaid source size limit.';
  if (!source.trim()) return 'This Mermaid block is empty.';
  // Inline directives and YAML frontmatter can override site-level options such as custom CSS.
  if (/%%\s*\{/.test(source) || /^\s*---(?:\r?\n|$)/.test(source)) {
    return 'Mermaid frontmatter and configuration directives are disabled.';
  }
  return null;
}

// Even after this envelope check, consume the payload only as an HTML img source.
function isDiagramImage(payload) {
  if (typeof payload !== 'string' || !payload.startsWith(DIAGRAM_IMAGE_PREFIX) ||
      payload.length > MAX_DIAGRAM_IMAGE_LENGTH) return false;
  const encoded = payload.slice(DIAGRAM_IMAGE_PREFIX.length);
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) return false;
  const svg = bytes.toString('utf8');
  return /^<svg(?:\s|>)/.test(svg) && svg.endsWith('</svg>');
}

module.exports = {
  DIAGRAM_IMAGE_PREFIX,
  MAX_DIAGRAM_IMAGE_LENGTH,
  MAX_DIAGRAM_SOURCE_LENGTH,
  diagramSourceError,
  isDiagramImage,
};
