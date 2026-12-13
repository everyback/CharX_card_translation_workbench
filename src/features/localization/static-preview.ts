const allowed = new Set(
  'div span p br hr b strong i em u s small sub sup blockquote pre code ul ol li table thead tbody tfoot tr td th caption h1 h2 h3 h4 h5 h6 section article header footer main aside details summary button label img style'.split(
    ' ',
  ),
);
const remove = new Set(
  'script iframe frame object embed link meta base svg math audio video source form input textarea select template noscript'.split(
    ' ',
  ),
);
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i;
function safeDeclarations(style: CSSStyleDeclaration) {
  const output: string[] = [];
  for (const property of Array.from(style)) {
    const value = style.getPropertyValue(property);
    const decoded = value
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\\([a-f\d]{1,6})\s?|\\(.)/gi, (_match, hex: string, character: string) =>
        hex ? String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16))) : character,
      );
    if (
      /(?:url\s*\(|@import|https?:|\/\/|image(?:-set)?\s*\(|src\s*\(|paint\s*\(|expression\s*\(|-moz-binding)/i.test(
        decoded,
      )
    )
      continue;
    output.push(`${property}:${value}${style.getPropertyPriority(property) ? '!important' : ''}`);
  }
  return output.join(';');
}
function safeStylesheet(source: string) {
  // Detached constructable stylesheets discard @import without making requests.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(source);
  function rules(list: CSSRuleList): string {
    return Array.from(list)
      .map((rule) => {
        if (rule instanceof CSSStyleRule) return `${rule.selectorText}{${safeDeclarations(rule.style)}}`;
        if (rule instanceof CSSMediaRule) return `@media ${rule.conditionText}{${rules(rule.cssRules)}}`;
        if (rule instanceof CSSSupportsRule)
          return `@supports ${rule.conditionText}{${rules(rule.cssRules)}}`;
        return '';
      })
      .join('\n');
  }
  return rules(sheet.cssRules);
}
export function staticPreviewDocument(source: string, images: Record<string, string> = {}) {
  const template = document.createElement('template');
  template.innerHTML = source;
  if (!/<[a-z][\s\S]*>/i.test(source)) {
    const pre = document.createElement('pre');
    pre.textContent = source;
    template.content.replaceChildren(pre);
  }
  const imageSources = new Map(
    Array.from(template.content.querySelectorAll('img')).map((img) => [img, img.getAttribute('src') || '']),
  );
  for (const node of Array.from(template.content.querySelectorAll('*'))) {
    const tag = node.tagName.toLowerCase();
    if (remove.has(tag)) {
      node.remove();
      continue;
    }
    if (!allowed.has(tag)) {
      node.replaceWith(...node.childNodes);
      continue;
    }
    for (const attr of Array.from(node.attributes))
      if (
        !['class', 'id', 'style', 'title', 'alt', 'width', 'height', 'colspan', 'rowspan', 'open'].includes(
          attr.name,
        )
      )
        node.removeAttribute(attr.name);
    if (node.hasAttribute('style')) node.setAttribute('style', safeDeclarations((node as HTMLElement).style));
    if (tag === 'style') node.textContent = safeStylesheet(node.textContent || '');
    if (tag === 'button') {
      node.setAttribute('disabled', '');
      node.setAttribute('type', 'button');
    }
  }
  // Resolve image sources from the original inert tree by order. No external URL is admitted.
  template.content.querySelectorAll('img').forEach((img) => {
    const ref = imageSources.get(img) || '';
    const value = images[ref] || (raster.test(ref) ? ref : '');
    if (value && raster.test(value)) img.setAttribute('src', value);
    else {
      const label = document.createElement('span');
      label.textContent = `[图片未解析：${ref || img.getAttribute('alt') || '动态资源'}]`;
      img.replaceWith(label);
    }
  });
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; base-uri 'none'; form-action 'none'"><style>body{margin:12px;color:#202838;background:white;font:15px/1.5 system-ui}img{max-width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}button{cursor:default}</style></head><body>${template.innerHTML}</body></html>`;
}
