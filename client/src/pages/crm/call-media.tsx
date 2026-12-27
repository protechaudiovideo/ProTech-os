import { LayoutRow } from '@/components/ui/layout-stack';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { LoadError } from '@/components/load-error';
import { get } from '@/lib/api';

export interface CallAvailability {
  hasRecording: boolean;
  hasTranscript: boolean;
  canLookup: boolean;
}

interface CallDetail {
  transcript: string | null;
  recordingUrl: string | null;
}

function Recording({ path }: { path: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <LoadError label="the recording" retry={() => setFailed(false)} />;
  return (
    <audio controls controlsList="nodownload" preload="none" aria-label="Call recording"
      className="h-9 w-full min-w-0 max-w-sm" src={path} onError={() => setFailed(true)} />
  );
}

export function CallMedia({ customerId, eventId, call }: {
  customerId: string; eventId: string; call: CallAvailability;
}) {
  const [expanded, setExpanded] = useState(false);
  const path = `/api/crm/customers/${encodeURIComponent(customerId)}/calls/${encodeURIComponent(eventId)}`;
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: [path], queryFn: () => get<CallDetail>(path),
    enabled: expanded, gcTime: 0, retry: false,
  });
  // Never pass a provider URL to the media element.
  const recording = call.hasRecording || data?.recordingUrl === path + '/audio';
  const canExpand = call.hasTranscript || call.canLookup;
  if (!recording && !canExpand) return null;
  return (
    <div className="mt-2">
      <LayoutRow>
        {recording && <Recording path={path + '/audio'} />}
        {canExpand && (
          <Button type="button" size="sm" variant="secondary" className="whitespace-normal" aria-expanded={expanded}
            onClick={() => setExpanded(open => !open)}>
            {expanded ? 'Hide details' : call.hasTranscript ? 'Show transcript' : recording ? 'Check for transcript' : 'Check for recording and transcript'}
          </Button>
        )}
      </LayoutRow>
      {expanded && (
        <div className="mt-2 text-small text-ink-muted" aria-live="polite">
          {isLoading ? 'Loading call details…' : error ? (
            <LoadError label="call details" error={error} retry={() => void refetch()} />
          ) : data?.transcript ? (
            <p className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md bg-surface-sunk p-3 text-sm text-ink" tabIndex={0}>{data.transcript}</p>
          ) : recording ? 'No transcript available.' : 'No recording or transcript available.'}
        </div>
      )}
    </div>
  );
}
