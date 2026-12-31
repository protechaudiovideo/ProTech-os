// Draws Layout's icon and legend primitives as SVG (the same primitives the PDF export draws).
import { iconPrims, type Prim } from '@shared/layout/geometry';
import { shapeSize, type DeviceDef } from '@shared/layout/devices';

export function PrimsSvg({ prims, hiddenTypes }: { prims: Prim[]; hiddenTypes?: string[] }) {
  return (
    <>
      {prims.map((p, i) => {
        switch (p.k) {
          case 'path':
            return <path key={i} d={p.d} transform={`translate(${p.x} ${p.y}) scale(${p.scale})`} fill={p.fill} stroke={p.stroke ?? 'none'} strokeWidth={p.sw} strokeLinejoin="round" />;
          case 'circle':
            return <circle key={i} cx={p.cx} cy={p.cy} r={p.r} stroke={p.stroke ?? 'none'} fill={p.fill ?? 'none'} strokeWidth={p.sw} />;
          case 'rect':
            return <rect key={i} x={p.x} y={p.y} width={p.w} height={p.h} stroke={p.stroke ?? 'none'} fill={p.fill ?? 'none'} strokeWidth={p.sw} />;
          case 'poly':
            return p.open ? (
              <polyline key={i} points={p.pts.map((q) => q.join(',')).join(' ')} stroke={p.stroke ?? 'none'} fill="none" strokeWidth={p.sw} />
            ) : (
              <polygon key={i} points={p.pts.map((q) => q.join(',')).join(' ')} stroke={p.stroke ?? 'none'} fill={p.fill ?? 'none'} strokeWidth={p.sw} strokeLinejoin="round" />
            );
          case 'text': {
            const row = p.legendRow;
            if (row && hiddenTypes?.includes(row.type)) {
              // The key is always white paper, including in dark mode. Keep both lines inside the original row.
              return (
                <g key={i} className="light">
                  <rect x={row.x} y={row.y} width={row.w} height={row.h} className="fill-danger-soft" />
                  <text data-testid={`legend-type-${row.type}`} x={p.x} y={p.y - p.size * 0.35}
                    className="fill-current text-danger" fontSize={p.size} fontFamily="Courier New, Courier, monospace"
                    fontWeight={700} style={{ userSelect: 'none' }}>
                    {p.text}<tspan x={p.x} dy={p.size * 1.25}>Hidden</tspan>
                  </text>
                </g>
              );
            }
            return (
              <text key={i} data-testid={row ? `legend-type-${row.type}` : undefined} x={p.x} y={p.y} fontSize={p.size} fill={p.color} textAnchor={p.anchor}
                dominantBaseline={p.mono ? 'alphabetic' : 'central'} dy={p.mono ? p.size * 0.285 : undefined}
                fontFamily={p.mono ? 'Courier New, Courier, monospace' : 'Helvetica, Arial, sans-serif'}
                fontWeight={p.bold ? 700 : 400} style={{ userSelect: 'none' }}>
                {p.text}
              </text>
            );
          }
        }
      })}
    </>
  );
}

/** Small standalone icon for the palette, lists and the icon key. */
export function IconPreview({ def, size = 22, className }: { def: DeviceDef; size?: number; className?: string }) {
  const [w, h] = shapeSize(def.shape, def.code);
  const m = Math.max(w, h) + 0.2;
  return (
    <svg width={size} height={size} viewBox={`${-m / 2} ${-m / 2} ${m} ${m}`} className={className ?? 'shrink-0'} aria-hidden>
      <PrimsSvg prims={iconPrims(def)} />
    </svg>
  );
}
