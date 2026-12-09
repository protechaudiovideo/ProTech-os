import type { ReactNode } from 'react';
import { AlertCircle, Check, Copy, Minus, Moon, PanelLeft, PanelRight, Plus, Redo2, RotateCcw, Sun, Trash2, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export type SaveState = { status: 'saved'; at: Date } | { status: 'error'; message: string };

interface Props {
  rackName: string;
  isSample: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectionCount: number;
  zoom: number;
  dark: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  save: SaveState;
  onNew: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onZoom: (z: number) => void;
  onToggleDark: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onRetrySave: () => void;
  nav?: ReactNode;
  saveSlot?: ReactNode;
  extra?: ReactNode;
  hideNew?: boolean;
  account?: ReactNode;
}

export function TopBar(p: Props) {
  return (
    <header className="shrink-0 surface-glass topbar-shadow relative z-30 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="h-11 max-md:h-12 flex items-center gap-2 px-3 border-b border-[var(--hairline)] min-w-0">
        <div className="flex shrink-0 items-center gap-2 pr-2">
          <span className="font-semibold tracking-tight text-[15px]">ProTech</span>
          <span className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground hidden xl:inline">Rack Builder</span>
        </div>
        {p.nav && <div className="hidden md:flex min-w-0 items-center">{p.nav}</div>}
        <div className="ml-auto shrink-0 flex items-center gap-1">
          <Btn label={p.dark ? 'Light mode' : 'Dark mode'} onClick={p.onToggleDark} testId="theme">{p.dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}</Btn>
          {p.account}
        </div>
      </div>
      <div className="h-12 max-md:h-14 flex items-center gap-0.5 px-2 min-w-0 overflow-x-auto overscroll-x-contain no-scrollbar">
        <Btn label="Toggle library panel" active={p.leftOpen} onClick={p.onToggleLeft} testId="toggle-left"><PanelLeft className="h-4 w-4" /></Btn>
        <div className="min-w-[96px] md:min-w-[120px] flex-1 flex items-center gap-2 px-2">
          <span className="truncate text-[13.5px] font-semibold" title={p.rackName} data-testid="text-rack-name">{p.rackName}</span>
          {p.isSample && <span className="shrink-0 rounded border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.12)] px-1.5 py-[1px] text-[10.5px] font-semibold uppercase tracking-wider">Sample</span>}
        </div>
        <div className="shrink-0 flex items-center gap-0.5 whitespace-nowrap">
          {p.extra}
          {!p.hideNew && <button onClick={p.onNew} className="ml-1 shrink-0 h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] btn-primary text-[12.5px] font-medium" data-testid="button-new-rack">
            <Plus className="h-3.5 w-3.5" /> <span className="hidden lg:inline">New rack</span>
          </button>}
          <Divider />
          <Btn label="Undo (Ctrl+Z)" onClick={p.onUndo} disabled={!p.canUndo} testId="undo"><Undo2 className="h-4 w-4" /></Btn>
          <Btn label="Redo (Ctrl+Shift+Z)" onClick={p.onRedo} disabled={!p.canRedo} testId="redo"><Redo2 className="h-4 w-4" /></Btn>
          <Divider />
          <Btn label="Duplicate selected (Ctrl+D)" onClick={p.onDuplicate} disabled={!p.selectionCount} testId="duplicate"><Copy className="h-4 w-4" /></Btn>
          <Btn label="Delete selected (Delete)" onClick={p.onDelete} disabled={!p.selectionCount} testId="delete" danger><Trash2 className="h-4 w-4" /></Btn>
          {p.selectionCount > 1 && <span className="text-[11px] text-muted-foreground font-mono tnum">{p.selectionCount} sel</span>}
          <Divider />
          {p.saveSlot ?? <SaveBadge save={p.save} onRetry={p.onRetrySave} />}
          <Divider />
          <Btn label="Zoom out" onClick={() => p.onZoom(p.zoom - 0.1)} disabled={p.zoom <= 0.6} testId="zoom-out"><Minus className="h-4 w-4" /></Btn>
          <button onClick={() => p.onZoom(1)} title="Reset zoom" className="tb-btn h-8 w-11 rounded-[7px] font-mono text-[11.5px] tnum hover:bg-muted inline-flex items-center justify-center gap-1" data-testid="button-zoom-reset">
            {Math.round(p.zoom * 100)}%
          </button>
          <Btn label="Zoom in" onClick={() => p.onZoom(p.zoom + 0.1)} disabled={p.zoom >= 1.8} testId="zoom-in"><Plus className="h-4 w-4" /></Btn>
          <Divider />
          <Btn label="Toggle details panel" active={p.rightOpen} onClick={p.onToggleRight} testId="toggle-right"><PanelRight className="h-4 w-4" /></Btn>
        </div>
      </div>
    </header>
  );
}

function SaveBadge({ save, onRetry }: { save: SaveState; onRetry: () => void }) {
  if (save.status === 'error')
    return (
      <div className="flex items-center gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 pl-2 pr-1 h-8 text-[11.5px] text-destructive" role="alert" data-testid="status-save">
        <AlertCircle className="h-3.5 w-3.5" />
        <span className="hidden md:inline">Not saved: {save.message}</span>
        <button onClick={onRetry} className="h-6 px-1.5 rounded inline-flex items-center gap-1 hover:bg-destructive/15 font-medium" data-testid="button-retry-save"><RotateCcw className="h-3 w-3" />Retry</button>
      </div>
    );
  return (
    <div className="flex shrink-0 items-center gap-1.5 px-2.5 h-7 rounded-full bg-muted text-[11.5px] text-foreground/80" title="Draft is stored locally in this browser only. There is no cloud saving." data-testid="status-save">
      <Check className="h-3.5 w-3.5 text-[hsl(var(--ok))]" />
      <span className="hidden lg:inline">Saved on this browser</span>
      <span className="font-mono tnum hidden xl:inline">{save.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
    </div>
  );
}

function Divider() {
  return <span className="mx-0.5 xl:mx-1 h-4 w-px shrink-0 bg-border" />;
}

function Btn({ children, label, onClick, disabled, active, danger, testId }: { children: ReactNode; label: string; onClick: () => void; disabled?: boolean; active?: boolean; danger?: boolean; testId: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'tb-btn h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-[7px] disabled:opacity-35 disabled:pointer-events-none',
        active ? 'bg-accent text-accent-foreground ' : 'text-foreground/75 hover:bg-muted hover:text-foreground',
        danger && 'hover:bg-destructive/10 hover:text-destructive',
      )}
      data-testid={`button-${testId}`}
    >
      {children}
    </button>
  );
}
