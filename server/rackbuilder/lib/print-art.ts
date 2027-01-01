// Render only our bundled drawings. A rack snapshot can contain a custom
// artwork URL, which must never trigger a server-side network request.
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { outlinePanelLabels } from './print-lettering';
import type { PDFDocument, PDFImage } from 'pdf-lib';
import { araknisPanel } from '../../../client/src/pages/rackbuilder/panel-diagram';
import { EquipmentFigure, type ArtDevice } from '../../../client/src/pages/rackbuilder/EquipmentFigure';
import { AraknisDiagram, araknisGrid, WattBoxDiagram, wattBoxTargets } from '../../../client/src/pages/rackbuilder/RackPanelArt';
import { TerminalDrawing } from '../../../client/src/pages/rackbuilder/TerminalDrawing';
import type { TerminalLayout } from '../../../client/src/pages/rackbuilder/terminal-parts';
import { coreTargets, speakerLayout } from '../../../client/src/pages/rackbuilder/speaker-layout';
import type { SignalUnit } from '@shared/signal-types';
import { panelSockets, type WiringPanel } from '@shared/rack-wiring';

export function printArt(pdf: PDFDocument, logo?: Buffer | null) {
  // Reuse the very same PDF image for repeated models. Keep this cache local
  // to one document and bound working memory on tall racks.
  const images = new Map<string, PDFImage>();
  async function render(node: ReactElement, width: number, height: number) {
    const scale = Math.min(1, 1250 / height);
    const markup = renderToStaticMarkup(createElement('svg', {
      xmlns: 'http://www.w3.org/2000/svg',
      width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
    }, node));
    const existing = images.get(markup);
    if (existing) return existing;
    // ProTechPanel uses a web-relative image and CSS filters. Substitute
    // the same bundled logo and bake the two tints into its alpha mask.
    const brand = 'href="/brand/protech-logo-trim-dark.png"';
    let source = await outlinePanelLabels(markup);
    if (logo && source.includes(brand)) {
      const tint = async (color: [number,number,number]) => {
        const bytes = await sharp(logo).ensureAlpha().linear([0,0,0,1],[...color,0]).png().toBuffer();
        return 'href="data:image/png;base64,'+bytes.toString('base64')+'"';
      };
      source=source.replace(brand,await tint([113,202,255])).replace(brand,await tint([255,255,255]));
    }
    const png = await sharp(Buffer.from(source)).png().toBuffer();
    const image = await pdf.embedPng(png);
    images.set(markup, image);
    return image;
  }
  return {
    equipment(device: ArtDevice, face: 'front' | 'rear', mounted: boolean | undefined, half: boolean, ru: number) {
      return render(createElement(EquipmentFigure, { device, face, mounted }), half ? 640 : 1280, 115 * ru);
    },
    terminal(layout: TerminalLayout, connected: Set<string>) {
      return render(createElement(TerminalDrawing, { layout, connected }), 1600, 1600 * layout.height / layout.width);
    },
    async mounted(unit: SignalUnit, connected: Set<string>) {
      const layout = speakerLayout(unit);
      if (!layout && unit.label !== 'Control4 CORE 3') return;
      const device = layout ? {manufacturer:'Sonos',model:layout.model,ru:2}
        : {manufacturer:'Control4',model:'CORE 3',ru:1};
      const width = layout?.width ?? 454, height = layout?.height ?? 90;
      const targets = layout ? layout.outputs.map(({id},i): [string,number,number,number,number] =>
        [id, layout.first+layout.pitch*i, (layout.top+layout.bottom)/2, layout.pitch,layout.bottom-layout.top]) : coreTargets;
      const panel = createElement('svg', {width:'100%',height:'100%',viewBox:'0 0 '+width+' '+height},
        createElement(EquipmentFigure,{device,face:'rear',mounted:false}),
        targets.map(([id,x,y,w,h])=>(connected.has(id) || connected.has(id.replace('ir-','serial-'))) &&
          createElement('rect',{key:id,x:x-w/2+1,y:y-h/2+1,width:w-2,height:h-2,rx:3,fill:'none',stroke:'#59e5b3',strokeWidth:2})));
      return render(panel,1600,1600*height/width);
    },
    async panels(panels: WiringPanel[]) {
      const result = new Map<WiringPanel, PDFImage>();
      for (const panel of panels) {
        if (!panel.sockets.every((s,i) => s.number === i+1)) continue;
        const sockets = panelSockets(panel);
        const state = {
          selected: 0,
          assigned: sockets.filter(s => s.sourceKey).map(s => s.number),
          reserved: sockets.filter(s => s.reserved).map(s => s.number),
        };
        const layout = panel.layout;
        if (panel.kind === 'power' && (layout === 'wb12' || layout === 'wb8' || layout === 'wb6')) {
          const targets = wattBoxTargets(layout);
          if (targets.targets.length !== panel.sockets.length) continue;
          result.set(panel, await render(createElement(WattBoxDiagram, { layout, ...state }), 1600, targets.height * 1.6));
        } else {
          const type = araknisPanel(panel);
          if (!type) continue;
          const grid = araknisGrid(panel.sockets.length, type, false);
          result.set(panel, await render(createElement(AraknisDiagram, { grid, ...state }), 1600, grid.height * 1.6));
        }
      }
      return result;
    },
  };
}
export type PrintArt = ReturnType<typeof printArt>;
