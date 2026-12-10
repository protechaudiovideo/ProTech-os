// The delivery map (TRK-024). The app drew events that have coordinates on an OpenStreetMap (Leaflet) map; no
// carrier integration fills coordinates, so in practice it always shows "No location data available". ProTech OS
// keeps that panel and, for events that do have coordinates, draws the same route and markers (status colours,
// latest marker larger, dashed line) on a plain plot with an "Open in OpenStreetMap" link, without loading map
// tiles from an outside host or adding the Leaflet packages.
import type { TrackingEvent } from "@shared/schema/protrack";
import { formatEventTimestamp } from "@/pages/protrack-app/lib/date-utils";

const statusColors: Record<string, string> = {
  pending: '#9ca3af',
  in_transit: '#3b82f6',
  out_for_delivery: '#f59e0b',
  delivered: '#22c55e',
  exception: '#ef4444',
  unknown: '#6b7280',
};

interface DeliveryMapProps {
  trackingEvents: TrackingEvent[];
  className?: string;
}

export function DeliveryMap({ trackingEvents, className }: DeliveryMapProps) {
  const eventsWithCoords = trackingEvents.filter(
    (e) => e.latitude && e.longitude
  );

  if (eventsWithCoords.length === 0) {
    return (
      <div className={`bg-muted rounded-lg flex items-center justify-center ${className || 'h-64'}`}>
        <p className="text-muted-foreground text-sm">No location data available</p>
      </div>
    );
  }

  const positions = eventsWithCoords.map((e) => [parseFloat(e.latitude!), parseFloat(e.longitude!)] as const);
  const lats = positions.map((p) => p[0]);
  const lngs = positions.map((p) => p[1]);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = Math.max(maxLat - minLat, 0.01), spanLng = Math.max(maxLng - minLng, 0.01);
  const point = ([lat, lng]: readonly [number, number]) => [10 + ((lng - minLng) / spanLng) * 280, 10 + ((maxLat - lat) / spanLat) * 180];
  const latest = positions[positions.length - 1]!;

  return (
    <div className={`rounded-lg bg-muted relative ${className || 'h-64'}`} style={{ minHeight: '250px' }} data-testid="delivery-map">
      <svg viewBox="0 0 300 200" className="w-full h-full">
        {positions.length > 1 && (
          <polyline
            points={positions.map((p) => point(p).join(',')).join(' ')}
            fill="none" stroke="#6366f1" strokeWidth={1.5} strokeOpacity={0.7} strokeDasharray="5 10"
          />
        )}
        {eventsWithCoords.map((event, index) => {
          const isLatest = index === eventsWithCoords.length - 1;
          const [x, y] = point(positions[index]!);
          return (
            <circle key={event.id} cx={x} cy={y} r={isLatest ? 6 : 4} fill={statusColors[event.status] || statusColors.unknown} stroke="white" strokeWidth={1}>
              <title>{`${event.location || 'Unknown location'} · ${event.status.replace('_', ' ')}${event.description ? ` · ${event.description}` : ''} · ${formatEventTimestamp(event.timestamp)}`}</title>
            </circle>
          );
        })}
      </svg>
      <a
        className="absolute bottom-2 right-2 text-xs underline text-muted-foreground"
        href={`https://www.openstreetmap.org/?mlat=${latest[0]}&mlon=${latest[1]}#map=8/${latest[0]}/${latest[1]}`}
        target="_blank"
        rel="noreferrer"
      >
        Open in OpenStreetMap
      </a>
    </div>
  );
}
