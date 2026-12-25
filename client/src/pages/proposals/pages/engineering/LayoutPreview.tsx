import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { osFetch } from '../../lib/osApi';
import { IconPreview, PrimsSvg } from '@/pages/layout/Prims';
import { DEVICE_MAP } from '@shared/layout/devices';
import { deviceUnit, iconPrims } from '@shared/layout/geometry';
import type { Floor } from '@shared/layout/types';
import type { Drawing, LayoutSnapshot } from '@shared/engineering-design';
import { ButtonLink, Banner, Button, Dialog, Field, Loading, Select } from '../../components/ui';

// Use the same PDF coordinates and device shapes as Layout. A preview never
// enters the editor store, changes the drawing or exports it to a client.
function Sheet({ plan, floor }: { plan: LayoutSnapshot; floor: Floor }) {
  const { widthPt: w, heightPt: h } = floor;
  const [image, setImage] = useState<string | null>();
  useEffect(() => {
    let closed = false;
    let url: string | undefined;
    import('@/pages/layout/editor/pdf')
      .then(async ({ renderPage, renderWidth }) => {
        if (closed) return;
        const rendered = await renderPage(plan.id, floor.fileId, floor.pageIndex, Math.min(1800, renderWidth(w, h)));
        if (closed) URL.revokeObjectURL(rendered);
        else {
          url = rendered;
          setImage(url);
        }
      })
      .catch(() => {
        if (!closed) setImage(null);
      });
    return () => {
      closed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [plan.id, floor.fileId, floor.pageIndex, w, h]);
  if (image === undefined) return <Loading label="Opening floor sheet…" />;
  if (!image) return <Banner kind="warn">Couldn’t load this floor sheet. Check the original in Floor plans.</Banner>;
  const devices = plan.doc.devices.filter((d) => d.floorId === floor.id);
  const cables = plan.doc.cables.filter((c) => c.floorId === floor.id);
  const flagged = devices.filter((d) => d.flagged).length;
  const groups = [...new Set(devices.map((d) => d.type))];
  const size = w / 400;
  return (
    <>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={
          floor.name +
          ' with ' +
          devices.length +
          (devices.length === 1 ? ' device' : ' devices') +
          ' and ' +
          cables.length +
          (cables.length === 1 ? ' cable route' : ' cable routes')
        }
        style={{ display: 'block', width: '100%', maxHeight: '48dvh' }}
      >
        <image href={image} width={w} height={h} preserveAspectRatio="none" />
        {cables.map((c) => (
          <polyline
            key={c.id}
            points={c.points.map((p) => p.join(',')).join(' ')}
            strokeWidth={size}
            stroke={c.color}
            fill="none"
          />
        ))}
        {devices.map((d) => {
          const unit = deviceUnit(plan.doc, w, d);
          const def = DEVICE_MAP[d.type];
          return (
            <g key={d.id} transform={`translate(${d.x} ${d.y}) rotate(${d.rot})`}>
              <title>
                {def?.name || 'Device'}
                {d.flagged ? ' · Check location' : ''}
              </title>
              {d.flagged && (
                <circle
                  r={unit * 1.2}
                  fill="none"
                  stroke="#c26100"
                  strokeWidth={size * 1.25}
                  strokeDasharray={size * 2}
                />
              )}
              {def ? (
                <g transform={`scale(${unit})`}>
                  <PrimsSvg prims={iconPrims(def)} />
                </g>
              ) : (
                <circle r={unit / 2} fill="#515151" />
              )}
            </g>
          );
        })}
      </svg>
      <div className="row small" style={{ flexWrap: 'wrap' }}>
        {groups.map((type) => (
          <span className="row" key={type}>
            {DEVICE_MAP[type] && <IconPreview def={DEVICE_MAP[type]} />}
            {DEVICE_MAP[type]?.name || 'Unknown device'} · {devices.filter((d) => d.type === type).length}
          </span>
        ))}
      </div>
      {!devices.length && <p>Place equipment on this floor in Floor plans.</p>}
      {flagged > 0 && <p>Check {flagged === 1 ? 'the marked location' : flagged + ' marked locations'} on site.</p>}
      <p className="muted small">
        {!floor.ptsPerFt && 'Scale unconfirmed. '}Measure the actual cable runs before committing to lengths.
      </p>
    </>
  );
}

export function LayoutPreview({ drawing, quoteId, close }: { drawing: Drawing; quoteId: string; close: () => void }) {
  const { id, jobId, version } = drawing.plan!;
  const [selected, select] = useState('');
  const {
    data: plan,
    isPending,
    isError,
  } = useQuery({
    queryKey: ['engineering', 'layout', quoteId, id, version],
    queryFn: () =>
      osFetch<LayoutSnapshot>(
        '/engineering/quotes/' + encodeURIComponent(quoteId) + '/layout/' + id + '?version=' + version,
      ),
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const floors = plan?.doc.floors ?? [];
  const floor = floors.find((f) => f.id === selected) ?? floors[0];
  return (
    <Dialog
      open
      wide
      focusTitle
      pinnedHeader
      title={drawing.label}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <ButtonLink variant="ghost"><a href={drawing.url} target="_blank" rel="noopener noreferrer">
            Open in Floor plans
          </a></ButtonLink>
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      {isPending ? (
        <Loading label="Checking the drawing…" />
      ) : isError || plan.id !== id || plan.version !== version || plan.jobId !== jobId || !floor ? (
        <Banner kind="warn">This drawing changed or is unavailable. Refresh Engineering before using it.</Banner>
      ) : (
        <div className="stack">
          {floors.length === 1 ? (
            <strong>{floor.name}</strong>
          ) : (
            <Field label="Floor">
              {(props) => (
                <Select {...props} value={floor.id} onChange={(e) => select(e.target.value)}>
                  {floors.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Sheet plan={plan} floor={floor} key={floor.id} />
        </div>
      )}
    </Dialog>
  );
}
