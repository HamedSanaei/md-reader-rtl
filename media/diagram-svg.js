'use strict';

const createDOMPurify = require('dompurify');
const purify = createDOMPurify(window);
const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAGMENT = /^#[a-z0-9_.:-]+$/i;
const LOCAL_PAINT = /url\(\s*(['"]?)#[a-z0-9_.:-]+\1\s*\)/gi;
const PAINT_PROPERTIES = new Set([
  'alignment-baseline', 'background', 'background-color', 'baseline-shift', 'color', 'direction',
  'dominant-baseline', 'fill', 'fill-opacity', 'fill-rule', 'filter', 'font', 'font-family', 'font-size',
  'font-style', 'font-weight', 'height', 'letter-spacing', 'line-height', 'margin', 'marker-end',
  'marker-mid', 'marker-start', 'opacity', 'overflow', 'paint-order', 'pointer-events', 'stroke',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity',
  'stroke-width', 'text-align', 'text-anchor', 'text-decoration', 'transform', 'unicode-bidi',
  'vector-effect', 'vertical-align', 'white-space', 'width', 'word-spacing',
  '--mermaid-font-family', '--mermaid-font-size',
]);

function localValue(value) {
  const rest = value.replace(LOCAL_PAINT, '');
  // CSSOM normalizes escaped identifiers in recognized properties. Reject remaining escapes,
  // resource loading functions, and nested rule syntax including inside custom properties.
  return !/[\\{}]/.test(rest) && !/(?:url|image|image-set|src|paint|element)\s*\(/i.test(rest);
}

function safeDeclarations(style) {
  return Array.from(style).filter((property) => PAINT_PROPERTIES.has(property))
    .map((property) => {
      const value = style.getPropertyValue(property);
      const priority = style.getPropertyPriority(property);
      return localValue(value) ? property + ':' + value + (priority ? ' !important;' : ';') : '';
    })
    .join('');
}

function safeStyleSheet(css) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return Array.from(sheet.cssRules)
    .filter((rule) => rule instanceof CSSStyleRule)
    .map((rule) => rule.selectorText + '{' + safeDeclarations(rule.style) + '}')
    .join('\n');
}

function sanitizeSvg(source, fontUrl) {
  const fragment = purify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['animate', 'animatemotion', 'animatetransform', 'feimage', 'foreignobject', 'image', 'set'],
    FORBID_ATTR: ['xml:base'],
  });
  const svg = fragment.querySelector('svg');
  if (!svg || svg.namespaceURI !== SVG_NS || !svg.hasAttribute('viewBox')) {
    throw new Error('Expected a scalable Mermaid SVG.');
  }
  for (const node of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of [...node.attributes]) {
      if (['href', 'xlink:href'].includes(attr.name)) {
        if (node.localName === 'a' || !FRAGMENT.test(attr.value)) node.removeAttribute(attr.name);
      } else if (PAINT_PROPERTIES.has(attr.name) || ['mask', 'clip-path'].includes(attr.name)) {
        if (!localValue(attr.value)) node.removeAttribute(attr.name);
      }
    }
    if (node.hasAttribute('style')) node.setAttribute('style', safeDeclarations(node.style));
    if (node.localName === 'style') node.textContent = safeStyleSheet(node.textContent);
  }
  if (fontUrl) {
    const font = document.createElementNS(SVG_NS, 'style');
    font.textContent = "@font-face{font-family:Vazirmatn;src:url('" + fontUrl + "') format('woff2');font-weight:100 900;}";
    svg.prepend(font);
  }
  const viewBox = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    throw new Error('Mermaid returned invalid SVG dimensions.');
  }
  svg.setAttribute('width', String(viewBox[2]));
  svg.setAttribute('height', String(viewBox[3]));
  svg.removeAttribute('style');
  const title = svg.querySelector('title')?.textContent.trim() || 'Mermaid diagram';
  const description = svg.querySelector('desc')?.textContent.trim();
  return { svg: new XMLSerializer().serializeToString(svg), title, description };
}

module.exports = { sanitizeSvg };
