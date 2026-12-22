'use strict';

const DIAGRAM_IMAGE_PREFIX = 'data:image/svg+xml;base64,';
const MAX_DIAGRAM_IMAGE_LENGTH = 1_500_000;
const MAX_DIAGRAM_SOURCE_LENGTH = 40_000;
const MAX_DIRECTIVE_LENGTH = 2_048;
const MAX_DIRECTIVE_DEPTH = 3;
const MAX_DIRECTIVE_KEYS = 64;
const MIN_FLOWCHART_SPACING = 10;
const MAX_FLOWCHART_SPACING = 200;

const ALLOWED_THEMES = new Set([
  'default', 'base', 'dark', 'forest', 'neutral',
  'neo', 'neo-dark', 'redux', 'redux-dark', 'redux-color', 'redux-dark-color',
]);

const ALLOWED_FLOWCHART_CURVES = new Set([
  'basis', 'bumpX', 'bumpY', 'cardinal', 'catmullRom', 'linear',
  'monotoneX', 'monotoneY', 'natural', 'step', 'stepAfter', 'stepBefore', 'rounded',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FRONTMATTER = /^\s*---(?:\r?\n|$)/;
const DIRECTIVE_OPEN = /%%\s*\{/g;
const DIRECTIVE_INIT = /^(?:init|initialize)\s*:\s*([\s\S]+)$/i;

function fail(error) {
  return { source: '', config: {}, ignored: [], warning: null, error };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scanSafety(value, depth, counter) {
  if (depth > MAX_DIRECTIVE_DEPTH) return 'Mermaid initialization directive exceeds the maximum nesting depth.';
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === 'object') {
        const nested = scanSafety(item, depth + 1, counter);
        if (nested) return nested;
      }
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return 'Mermaid initialization directive contains a forbidden property name.';
    }
    counter.keys += 1;
    if (counter.keys > MAX_DIRECTIVE_KEYS) {
      return 'Mermaid initialization directive contains too many properties.';
    }
    const child = value[key];
    if (child !== null && typeof child === 'object') {
      const nested = scanSafety(child, depth + 1, counter);
      if (nested) return nested;
    }
  }
  return null;
}

function isValidSpacing(value) {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= MIN_FLOWCHART_SPACING && value <= MAX_FLOWCHART_SPACING;
}

function formatIgnoredWarning(ignored) {
  if (!ignored.length) return null;
  const shown = ignored.slice(0, 5).map((name) => name.slice(0, 40));
  const extra = ignored.length > 5 ? ` (+${ignored.length - 5} more)` : '';
  return `Ignored unsupported Mermaid configuration: ${shown.join(', ')}${extra}.`;
}

function parseDiagramSource(source) {
  if (typeof source !== 'string') return fail('This Mermaid block is empty.');
  if (source.length > MAX_DIAGRAM_SOURCE_LENGTH) return fail('This diagram exceeds the Mermaid source size limit.');
  if (!source.trim()) return fail('This Mermaid block is empty.');
  if (FRONTMATTER.test(source)) return fail('Mermaid frontmatter configuration is disabled.');

  const openings = [...source.matchAll(DIRECTIVE_OPEN)];
  if (openings.length === 0) {
    return { source, config: {}, ignored: [], warning: null, error: null };
  }
  if (openings.length > 1) {
    return fail('Multiple Mermaid initialization directives are not supported.');
  }

  const openMatch = openings[0];
  const openStart = openMatch.index;
  const openEnd = openStart + openMatch[0].length;
  const closeIndex = source.indexOf('}%%', openEnd);
  if (closeIndex < 0) {
    return fail('Malformed Mermaid initialization directive: missing closing "}%%".');
  }
  const closeEnd = closeIndex + 3;

  // Require the directive to occupy its own line(s) so separation from diagram syntax is unambiguous.
  const lineStart = source.lastIndexOf('\n', openStart - 1) + 1;
  const prefixOnLine = source.slice(lineStart, openStart);
  const nextNewline = source.indexOf('\n', closeEnd);
  const suffixOnLine = source.slice(closeEnd, nextNewline < 0 ? source.length : nextNewline);
  if (/[^\t ]/.test(prefixOnLine) || /[^\t \r]/.test(suffixOnLine)) {
    return fail('Malformed Mermaid initialization directive: place %%{init: {...}}%% on its own line.');
  }

  if (closeEnd - openStart > MAX_DIRECTIVE_LENGTH) {
    return fail('Mermaid initialization directive exceeds the allowed size limit.');
  }

  const inner = source.slice(openEnd, closeIndex).trim();
  const initMatch = DIRECTIVE_INIT.exec(inner);
  if (!initMatch) {
    return fail('Unsupported or malformed Mermaid directive. Use %%{init: {...}}%% with valid JSON.');
  }

  let parsed;
  try {
    parsed = JSON.parse(initMatch[1]);
  } catch {
    return fail('Malformed Mermaid initialization directive. Use valid JSON inside %%{init: {...}}%%.');
  }
  if (!isPlainObject(parsed)) {
    return fail('Malformed Mermaid initialization directive: expected a JSON object.');
  }

  const safetyError = scanSafety(parsed, 0, { keys: 0 });
  if (safetyError) return fail(safetyError);

  const config = {};
  const ignored = [];
  for (const key of Object.keys(parsed)) {
    const value = parsed[key];
    if (key === 'theme') {
      if (typeof value === 'string' && ALLOWED_THEMES.has(value)) config.theme = value;
      else ignored.push('theme');
    } else if (key === 'flowchart') {
      if (!isPlainObject(value)) {
        ignored.push('flowchart');
        continue;
      }
      const flowchart = {};
      for (const subKey of Object.keys(value)) {
        const subValue = value[subKey];
        if (subKey === 'curve') {
          if (typeof subValue === 'string' && ALLOWED_FLOWCHART_CURVES.has(subValue)) flowchart.curve = subValue;
          else ignored.push('flowchart.curve');
        } else if (subKey === 'nodeSpacing') {
          if (isValidSpacing(subValue)) flowchart.nodeSpacing = subValue;
          else ignored.push('flowchart.nodeSpacing');
        } else if (subKey === 'rankSpacing') {
          if (isValidSpacing(subValue)) flowchart.rankSpacing = subValue;
          else ignored.push('flowchart.rankSpacing');
        } else {
          ignored.push(`flowchart.${subKey}`);
        }
      }
      if (Object.keys(flowchart).length) config.flowchart = flowchart;
    } else {
      ignored.push(key);
    }
  }

  const before = source.slice(0, lineStart);
  const after = nextNewline < 0 ? '' : source.slice(nextNewline + 1);
  const stripped = before + after;

  if (!stripped.trim()) return fail('This Mermaid block is empty.');
  if (FRONTMATTER.test(stripped)) return fail('Mermaid frontmatter configuration is disabled.');
  if (/%%\s*\{/.test(stripped) || /\}%%/.test(stripped)) {
    return fail('Malformed Mermaid initialization directive.');
  }

  return {
    source: stripped,
    config,
    ignored,
    warning: formatIgnoredWarning(ignored),
    error: null,
  };
}

function diagramSourceError(source) {
  return parseDiagramSource(source).error;
}

function buildMermaidConfig(directiveConfig, appearance, fontFamily) {
  const safe = isPlainObject(directiveConfig) ? directiveConfig : {};
  const flowchart = { htmlLabels: false };
  if (isPlainObject(safe.flowchart)) {
    if (typeof safe.flowchart.curve === 'string' && ALLOWED_FLOWCHART_CURVES.has(safe.flowchart.curve)) {
      flowchart.curve = safe.flowchart.curve;
    }
    if (isValidSpacing(safe.flowchart.nodeSpacing)) {
      flowchart.nodeSpacing = safe.flowchart.nodeSpacing;
    }
    if (isValidSpacing(safe.flowchart.rankSpacing)) {
      flowchart.rankSpacing = safe.flowchart.rankSpacing;
    }
  }
  const theme = typeof safe.theme === 'string' && ALLOWED_THEMES.has(safe.theme)
    ? safe.theme
    : (appearance === 'dark' ? 'dark' : 'default');
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    arrowMarkerAbsolute: false,
    maxTextSize: MAX_DIAGRAM_SOURCE_LENGTH,
    maxEdges: 500,
    theme,
    fontFamily,
    themeVariables: { fontFamily },
    flowchart,
  };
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
  ALLOWED_FLOWCHART_CURVES,
  ALLOWED_THEMES,
  DIAGRAM_IMAGE_PREFIX,
  MAX_DIAGRAM_IMAGE_LENGTH,
  MAX_DIAGRAM_SOURCE_LENGTH,
  MAX_DIRECTIVE_LENGTH,
  MAX_FLOWCHART_SPACING,
  MIN_FLOWCHART_SPACING,
  buildMermaidConfig,
  diagramSourceError,
  isDiagramImage,
  parseDiagramSource,
};
