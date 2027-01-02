import { Table } from '@/components/ui/table';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import type { MediaBoxDoc, MediaBoxAssessment } from '@shared/media-box';
import type { MediaBoxView as SavedBox } from '@shared/media-box-api';
import { dateTime } from './api';
import { MediaBoxView } from './MediaBoxView';
import { lidGap, dimensions, interior, portName, titleCase } from './mediaBoxData';
import './media-print.css';

export function MediaPrint({ record, doc, name, assessment, saved }: {
  record: SavedBox; doc: MediaBoxDoc; name: string; assessment: MediaBoxAssessment; saved: boolean;
}) {
  const url = new URL('/rack-builder/media-boxes/' + record.id, window.location.origin);
  url.searchParams.set('version', String(record.viewingVersion));
  return createPortal(<article className="media-box-print">
    <header>
      <div>
        <strong>ProTech Audio &amp; Video · Media box · {saved ? 'v' + record.viewingVersion : 'Unsaved preview'}</strong>
        <h1>{name}</h1>
        <p>{[record.job.name, record.job.number, record.job.address].filter(Boolean).join(' · ')}</p>
        <p>{record.viewingVersion !== record.version && 'Historical version · '}{record.viewingLockedBy ? 'Locked by ' + record.viewingLockedBy : 'Draft'} · {titleCase(assessment.status)}</p>
        <p>{record.viewingCreatedBy} · {dateTime(record.viewingCreatedAt)}</p>
      </div>
      {saved && <QRCodeSVG value={String(url)} size={86} marginSize={3} />}
    </header>
    <h2>{doc.box.name}</h2>
    <p>Usable interior · {interior(doc.box)} · Cover intrusion {doc.box.coverDepth == null ? 'unknown' : doc.box.coverDepth + ' in'} · Cover gap {lidGap(doc)}</p>
    <p>{[doc.box.mounting, doc.box.fastening, doc.box.notes, doc.notes].filter(Boolean).join(' · ')}</p>
    <MediaBoxView doc={doc} print readOnly />
    <p>Verify measurements and service space on site. Unknown dimensions appear as placeholders.</p>
    <h2>Equipment · {name} · {saved ? 'v' + record.viewingVersion : 'Unsaved preview'}</h2>
    <Table layout="embedded" density="inherit">
      <thead><tr><th>#</th><th>Item</th><th>W × H × D</th><th>Left / top / back (in)</th><th>Mount and fasteners</th></tr></thead>
      <tbody>{doc.items.map((i, n) => <tr key={i.id}>
        <td>{n + 1}</td><td>{i.name}<br />{i.model}{i.unit && ' · Unit ' + i.unit}</td>
        <td>{dimensions(i)} · {i.rotation}°</td>
        <td>{[i.x,i.y,i.z].map(v => Number(v.toFixed(3))).join(' / ')}</td>
        <td>{[i.mounting, i.fastening, i.notes].filter(Boolean).join(' · ') || 'Confirm'}</td>
      </tr>)}</tbody>
    </Table>
    {!!doc.connections.length && <>
      <h2>Connections</h2>
      <Table layout="embedded" density="inherit">
        <thead><tr><th>Cable</th><th>From</th><th>To</th><th>Check</th></tr></thead>
        <tbody>{doc.connections.map(c => <tr key={c.id}>
          <td>{c.label || titleCase(c.signal)}</td><td>{portName(doc, c.from)}</td><td>{portName(doc, c.to)}</td>
          <td>{c.tested ? 'Tested' : 'Needs test'} {c.notes}</td>
        </tr>)}</tbody>
      </Table>
    </>}
    {!!assessment.issues.length && <><h2>Review on site</h2>{assessment.issues.map((issue, i) => <p key={i}>{issue.message}</p>)}</>}
  </article>, document.body);
}
