import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { rowLink } from './clean-kit';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';
import type { TodayCard } from '@shared/today';
import {
  actions, conversationPrompt, dayAfter, qualityTopics, type Action, type Conversation,
  type QualityTopic, type StandardExample,
} from '@shared/today-decisions';

const api = '/api/today';
const labels: Record<Action,string> = {
  reviewed: 'Review completed', booked: 'Next call booked', missed: 'Missed or canceled',
  contacted: 'Followed up manually', replied: 'Client replied', stop: 'End follow-ups',
};

function useRecord(path: string, close: () => void) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (body: object) => post(api + path, body),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: [api + path] });
      close();
      await cache.invalidateQueries({ queryKey: [api], exact: true });
    },
  });
}

function ConversationForm({ row, today, close }: { row: Conversation; today: string; close: () => void }) {
  const [action,setAction] = useState<Action>();
  const [date,setDate] = useState(dayAfter(today, 2));
  const save = useRecord('/conversations',close);
  const prompt = conversationPrompt(row,today);
  const stop = action === 'replied' || action === 'stop';
  return <>
    <DialogHeader>
      <DialogTitle>{row.project}</DialogTitle>
      <DialogDescription>{row.client} · {row.number}</DialogDescription>
    </DialogHeader>
    <Link className="flex min-h-11 items-center gap-1 text-brand" href={row.href}>Open proposal <ChevronRight className="size-4" /></Link>
    <p className="text-body">{prompt?.reason ?? 'Next conversation recorded.'}</p>
    {prompt?.draft && <div className="grid gap-1">
      <Label htmlFor="private-followup">Suggested wording for your review</Label>
      <Textarea id="private-followup" className="min-h-32" readOnly value={prompt.draft} onFocus={e => e.target.select()} />
    </div>}
    <div className="grid gap-2">
      <Label htmlFor="review-result">What happened?</Label>
      <Select value={action} onValueChange={v => setAction(v as Action)}>
        <SelectTrigger className="min-h-11" id="review-result"><SelectValue placeholder="Choose an outcome" /></SelectTrigger>
        <SelectContent>{actions.filter(a => a !== 'contacted' || (!row.newActivity && (!row.silentSince || today < dayAfter(row.silentSince,7)))).map(a =>
          <SelectItem key={a} value={a}>{labels[a]}</SelectItem>)}</SelectContent>
      </Select>
    </div>
    {action === 'booked' && <div className="grid gap-2"><Label htmlFor="booked-on">Existing appointment date</Label>
      <Input className="min-h-11 w-full min-w-0" id="booked-on" type="date" min={today} value={date} onChange={e=>setDate(e.target.value)} /></div>}
    <p className="text-small text-ink-muted">
      {stop ? 'This clears the reminder and leaves the proposal open.' : action === 'booked' ? 'Today will remind you on this date. Your calendar stays unchanged.' :
        'Plan the next conversation two or three days out. Today will remind you in two days or at the one-week decision.'} Nothing is sent.
    </p>
    {save.error && <p className="text-danger" role="alert">{save.error.message}</p>}
    <Button className="min-h-11" disabled={!action || save.isPending || (action==='booked' && (!date || date<today))}
      onClick={() => save.mutate({ quoteId:row.quoteId,revision:row.revision,version:row.version,action,date:action==='booked'?date:undefined })}>
      {save.isPending ? 'Saving…' : 'Record outcome'}
    </Button>
  </>;
}

type Quality = { entries: StandardExample[]; next: QualityTopic | null };

function StandardForm({ data, close }: { data:Quality; close:()=>void }) {
  const [topic,setTopic] = useState<QualityTopic>(data.next ?? data.entries[0]?.topic ?? 'rack');
  const entry = data.entries.find(e=>e.topic===topic);
  const save = useRecord('/quality',close);
  return <>
    <DialogHeader>
      <DialogTitle>Installation standards</DialogTitle>
      <DialogDescription>Save a draft for handbook review. Keep names, addresses and passwords out of the example.</DialogDescription>
    </DialogHeader>
    <Select value={topic} onValueChange={v => setTopic(v as QualityTopic)}>
      <SelectTrigger className="min-h-11" aria-label="Topic"><SelectValue /></SelectTrigger>
      <SelectContent>{Object.entries(qualityTopics).map(([k,v])=><SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
    </Select>
    <form key={topic} className="grid gap-4" onSubmit={event=>{
      event.preventDefault();
      save.mutate({topic,version:entry?.version??0,...Object.fromEntries(new FormData(event.currentTarget))});
    }}>
      {([['example','What does a good install look like?'],['checkFor','What do you check?'],['rework','When should the crew redo it?']] as const).map(([k,label])=>
        <div key={k} className="grid gap-2"><Label htmlFor={k}>{label}</Label><Textarea name={k} id={k} defaultValue={entry?.[k]} required minLength={3} maxLength={1200}/></div>)}
      {save.error && <p className="text-danger" role="alert">{save.error.message}</p>}
      <Button className="min-h-11 w-full" type="submit" disabled={save.isPending}>{save.isPending?'Saving…':'Save example'}</Button>
    </form>
  </>;
}

export function TodayDecisions({card, today}: {card:TodayCard; today:string}) {
  const [selected,select] = useState<string|null>(null);
  const quality = card.id==='quality-examples';
  const sales = useQuery<Conversation[]>({queryKey:[api+'/conversations'], enabled:!!selected && !quality, staleTime:0, refetchOnWindowFocus:false});
  const examples = useQuery<Quality>({queryKey:[api+'/quality'],enabled:!!selected && quality,staleTime:0,refetchOnWindowFocus:false});
  const record = sales.data?.find(r=>r.quoteId===selected);
  const close=()=>select(null);
  const rows=quality && !card.items.length ? [{id:'examples', title:'Review examples', subtitle:card.summary}] : card.items;
  const current=quality?examples:sales;
  return <section className="min-w-0" data-testid={'card-today-'+card.id}>
    <h2 className="mb-2 px-1 text-heading">{card.title} <span className="text-ink-muted">{card.count || ''}</span></h2>
    <div className="divide-y divide-line rounded-xl border border-line bg-surface">
      {rows.map(item=><button type="button" key={item.id} onClick={()=>select(item.id)}
        className={cn(rowLink, 'px-4 py-3')}>
        <span className="min-w-0 flex-1 break-words"><span className="block text-body-strong">{item.title}</span>
          <span className="block text-small text-ink-muted">{item.subtitle}</span></span>
        {'badge' in item && item.badge && <span className="text-small text-warn">{item.badge}</span>}
        <ChevronRight className="size-4 shrink-0 text-ink-muted"/>
      </button>)}
    </div>
    <Dialog open={!!selected} onOpenChange={open=>!open && close()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        {current.isFetching || current.isError || !(quality ? examples.data : record)
          ? <DialogHeader><DialogTitle>{card.title}</DialogTitle><DialogDescription>
            {current.isFetching?'Loading…':'This item is unavailable. Close and refresh Today.'}</DialogDescription></DialogHeader>
          : quality ? <StandardForm data={examples.data!} close={close}/> : <ConversationForm row={record!} today={today} close={close}/>}
      </DialogContent>
    </Dialog>
  </section>;
}
