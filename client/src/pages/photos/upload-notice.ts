import { toast } from '@/hooks/use-toast';

// The camera and viewer can belong to different components. Keep only the
// acknowledgement's own handle so a later error or retry is never dismissed.
let dismissNotice: (() => void) | undefined;

export function announceUpload(title: string, destination: string) {
  dismissNotice = toast({ title, description: 'To ' + destination + '. Kept on this device until uploaded.' }).dismiss;
}

export function dismissUploadNotice() {
  dismissNotice?.();
  dismissNotice = undefined;
}
