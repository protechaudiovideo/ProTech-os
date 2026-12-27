import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, useEffect, useId } from 'react';
import { ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';

export function SerialField({ barcode, onBarcode }: { barcode?: boolean; onBarcode?: (code: string) => void }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [active, setActive] = useState(!!barcode);
  const [serial, setSerial] = useState('');
  const [warning, setWarning] = useState('');
  useEffect(() => {
    if (!active) return;
    let closed = false;
    let reader: import('html5-qrcode').Html5Qrcode | undefined;
    async function stop() {
      if (reader?.isScanning) await reader.stop().catch(() => undefined);
    }
    async function start() {
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        if (closed) return;
        reader = new Html5Qrcode('camera-' + id, { verbose: false });
        await reader.start(
          { facingMode: 'environment' },
          { fps: 8 },
          (value) => {
            if (closed) return;
            const code = value.trim();
            if (!code || code.length > 120 || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/ -]*$/.test(code)) {
              setWarning(
                barcode ? 'Use the printed inventory barcode.' : 'Use the printed serial number on the unit.',
              );
            } else {
              setSerial(code);
              if (barcode) onBarcode?.(code);
              else setWarning('Check the scanned number against the label before saving.');
            }
            setActive(false);
          },
          () => undefined,
        );
        if (closed) await stop();
      } catch {
        if (!closed) {
          setWarning(
            barcode
              ? 'Camera unavailable. Type the barcode or use a handheld scanner.'
              : 'Camera unavailable. Type the serial number or use a handheld scanner.',
          );
          setActive(false);
        }
      }
    }
    void start();
    return () => {
      closed = true;
      void stop();
    };
  }, [active, id, barcode, onBarcode]);
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={'serial-' + id}>{barcode ? 'Inventory barcode' : 'Serial number, if present'}</Label>
      <LayoutRow wrap={false}>
        <Input
          id={'serial-' + id}
          name={barcode ? 'barcode' : 'serial'}
          value={serial}
          onChange={(e) => {
            setSerial(e.target.value);
            if (barcode) {
              setActive(false);
              onBarcode?.('');
            }
          }}
          autoComplete="off"
          maxLength={120}
        />
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setWarning('');
            setActive(!active);
          }}
        >
          <ScanLine />
          {active ? 'Stop' : 'Scan'}
        </Button>
      </LayoutRow>
      <div id={'camera-' + id} hidden={!active} className="min-w-0 overflow-hidden rounded-lg" />
      {warning && (
        <p role="status" className="text-xs text-muted-foreground">
          {warning}
        </p>
      )}
    </div>
  );
}
