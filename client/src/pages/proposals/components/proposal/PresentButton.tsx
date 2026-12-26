import { ChevronDown, FileText, Presentation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Menu } from '../ui';

export type PresentationFormat = 'scroll' | 'slides';

// Keep existing slide bookmarks working. This choice is local to the meeting.
export function presentationSearch(format: PresentationFormat) {
  return format === 'slides' ? '?present=1' : '?present=scroll';
}

export function PresentButton({ disabled, onPresent }: {
  disabled?: boolean;
  onPresent: (format: PresentationFormat) => void;
}) {
  return (
    <div className="present-button inline-flex items-center gap-1" role="group" aria-label="Present proposal">
      <Button type="button" size="sm" inset="compact" variant="secondary" disabled={disabled}
        title="Present scrolling proposal" onClick={() => onPresent('scroll')}>
        <Presentation aria-hidden /> Present
      </Button>
      <Menu
        align="start"
        trigger={
          <Button type="button" size="sm" variant="secondary" iconOnly="always" aria-label="Choose presentation format" disabled={disabled}>
            <ChevronDown aria-hidden />
          </Button>
        }
        items={[
          { label: 'Scrolling proposal', icon: <FileText aria-hidden />, onSelect: () => onPresent('scroll') },
          { label: 'Animated slides', icon: <Presentation aria-hidden />, onSelect: () => onPresent('slides') },
        ]}
      />
    </div>
  );
}
