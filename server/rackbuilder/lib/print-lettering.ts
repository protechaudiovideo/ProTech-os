// A serverless worker can have no installed fonts. Convert only the small labels
// in our own panel art to outlines before rasterizing. The PDF tables and
// captions stay searchable text. No external fonts or machine setup required.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit, { type Font } from '@pdf-lib/fontkit';
import { defaultTreeAdapter as tree, html, parseFragment, serialize, type DefaultTreeAdapterTypes as Dom } from 'parse5';

let drawingFont: Font | undefined;

function group(parent: Dom.Element, name: string, attributes: Record<string, string>) {
  const child = tree.createElement(name, html.NS.SVG, Object.entries(attributes).map(([name,value])=>({name,value})));
  tree.appendChild(parent, child);
  return child;
}

type Style = Record<string, string>;
function attributes(el: Dom.Element): Style {
  return Object.fromEntries(el.attrs.map(a => [a.name, a.value]));
}

function lettering(el: Dom.Element, style: Style, font: Font) {
  const parts = el.childNodes.flatMap(node => {
    const attrs = tree.isElementNode(node) ? attributes(node) : {};
    const str = tree.isTextNode(node) ? node.value : tree.isElementNode(node)
      ? node.childNodes.filter(tree.isTextNode).map(n => n.value).join('') : '';
    if (!str) return [];
    const s = {...style,...attrs};
    const run = font.layout(str);
    const scale = (parseFloat(s['font-size']) || 16) / font.unitsPerEm;
    const space = parseFloat(s['letter-spacing']) || 0;
    return [{run, scale, space, s, width:run.advanceWidth * scale + space * run.glyphs.length}];
  });
  const natural = parts.reduce((sum,p) => sum + p.width, 0) - (parts.at(-1)?.space ?? 0);
  const width = parseFloat(style.textLength) || natural;
  const anchor = style['text-anchor'];
  const x = (parseFloat(style.x) || 0) - (anchor === 'middle' ? width/2 : anchor === 'end' ? width : 0);
  const y = parseFloat(style.y) || 0;
  // Preserve the original transform, color and clipping on the outer group.
  el.nodeName = el.tagName = 'g';
  el.childNodes = [];
  el.attrs = el.attrs.filter(a => !['x','y','textLength','lengthAdjust'].includes(a.name));
  const line = group(el, 'g', {transform:'translate('+x+' '+y+') scale('+(natural ? width/natural : 1)+' 1)'});
  let cursor = 0;
  for (const {run, scale, space, s, width:advance} of parts) {
    const fill = s.fill ?? 'black';
    const bold = s['font-weight'] === 'bold' || Number(s['font-weight']) >= 600;
    const span = group(line, 'g', {
      transform:'translate('+cursor+') scale('+scale+' '+(-scale)+')'+(s['font-style']==='italic'?' skewX(12)':''),
      fill, stroke:bold ? fill : 'none', 'stroke-width':'44', 'stroke-linejoin':'round',
    });
    let dx = 0;
    run.glyphs.forEach((glyph,i)=>{
      const pos = run.positions[i];
      const d = glyph.path.toSVG();
      if (d) group(span, 'path', {d, transform:'translate('+(dx+pos.xOffset)+' '+pos.yOffset+')'});
      dx += pos.xAdvance + space/scale;
    });
    cursor += advance;
  }
}

export async function outlinePanelLabels(svg: string): Promise<string> {
  if (!svg.includes('<text')) return svg;
  const font = drawingFont ??= fontkit.create(await readFile(join(process.cwd(),'server/assets/sign/DejaVuSans.ttf')));
  const fragment = parseFragment(svg);
  const inheritable = new Set(['font-size','font-weight','font-style','fill','letter-spacing','text-anchor']);
  function visit(parent: Dom.ParentNode, inherited: Style) {
    for (const child of parent.childNodes) {
      if (!tree.isElementNode(child) || !child.childNodes.length) continue;
      const style = {...inherited,...attributes(child)};
      if (child.tagName === 'text') lettering(child,style,font);
      else visit(child,Object.fromEntries(Object.entries(style).filter(([name])=>inheritable.has(name))));
    }
  }
  visit(fragment,{});
  return serialize(fragment).replaceAll('&nbsp;','&#160;');
}
