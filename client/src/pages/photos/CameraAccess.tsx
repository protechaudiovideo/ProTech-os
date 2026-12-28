import { isIPhoneApp } from '@/lib/iphone-app';
import { useState } from 'react';
import { Camera, Mic, Settings2, X } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { motionStyle } from '@/components/ds/motion';
import { Button } from '@/components/ui/button';

export function CameraAccess({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button type="button" surface="camera-tool" disabled={disabled} data-testid="camera-access" aria-label="Camera and microphone permissions">
          <Settings2 />
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay style={motionStyle('panel')} className="pt-motion-pair fixed inset-0 z-[160] bg-black/60" />
        <Dialog.Content data-pt-side="bottom" data-covers-bar="" data-testid="camera-access-help"
          className="pt-motion-pair fixed inset-x-3 bottom-3 z-[161] mx-auto max-w-sm overflow-y-auto rounded-3xl border border-white/10 bg-[#1c1c1e] p-5 text-white shadow-xl outline-none"
          style={{ ...motionStyle('panel'), maxHeight: '85dvh', paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-lg font-semibold">Camera &amp; microphone</Dialog.Title>
            <Dialog.Close asChild>
              <Button type="button" surface="media-tool" aria-label="Close permissions"><X /></Button>
            </Dialog.Close>
          </div>
          {isIPhoneApp() ? (
            <Dialog.Description className="mt-2 text-sm leading-5 text-white/75">
              Allow camera access when prompted. To change access later, open Settings → Privacy &amp; Security → Camera and turn on ProTech OS. For video with sound, repeat under Microphone.
            </Dialog.Description>
          ) : (
            <>
              <Dialog.Description className="mt-2 text-sm leading-5 text-white/75">
                Your browser remembers permissions for each site. To skip repeat prompts, change them for <strong className="break-all text-white">{location.hostname}</strong>.
              </Dialog.Description>
              <div className="my-4 rounded-2xl bg-white/[0.07] px-4 py-3 text-sm">
                <h3 className="font-semibold">In Safari on iPhone</h3>
                <p className="my-2 leading-5 text-white/80">Open this site in Safari. Tap the page menu in the address bar, then Website Settings. If needed, tap More (…) first.</p>
                {[Camera, Mic].map((Icon, i) => (
                  <div key={i} className="flex items-center gap-2 border-t border-white/10 py-2">
                    <Icon className="size-4" />{i ? 'Microphone' : 'Camera'}<span className="ml-auto font-medium text-[#72c5ff]">Allow</span>
                  </div>
                ))}
                <p className="text-xs text-white/65">Choose Allow for both, then reopen the camera.</p>
              </div>
              {!apple && <p className="mb-3 text-sm text-white/75">In other browsers, open Site settings from the address bar and allow the camera and microphone.</p>}
              <p className="text-xs leading-5 text-white/60">If you use a Home Screen shortcut and still see prompts, try opening this site directly in Safari.</p>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
