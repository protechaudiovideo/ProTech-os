import { ChevronDown, FileText, Presentation } from 'lucide-react';
import { Button, Menu } from '../ui';
import './present-button.css';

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
    <div className="present-button" role="group" aria-label="Present proposal">
      <Button size="s" variant="signal" icon={<Presentation aria-hidden />} disabled={disabled}
        title="Present scrolling proposal" onClick={() => onPresent('scroll')}>
        Present
      </Button>
      <Menu
        align="start"
        trigger={
          <Button size="s" variant="signal" aria-label="Choose presentation format" disabled={disabled}>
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
