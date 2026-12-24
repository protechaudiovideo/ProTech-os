import { describe, expect, it } from 'vitest';
import { evidenceOccursIn, segmentTranscript, splitOnWhitespace } from '@shared/proposals/transcript';
import { DEMO_TRANSCRIPT, DEMO_TRANSCRIPT_SOURCE_ID, DEMO_TRANSCRIPT_TITLE } from '../../../server/proposals/fixtures/demoTranscript';
import { completeAnalysis, acquireAnalysisLease } from '../../../server/proposals/services/transcripts';
import type { TranscriptAnalysis } from '@shared/proposals/transcript';
import { addProduct, api, makeEnv, makeOwner, run, ws } from './helpers';

const LONG_TEXT = 'We would like music in the kitchen and a better Wi-Fi network upstairs please.';

describe('transcript segmentation', () => {
  it('normalizes BOM/CRLF and parses Plaud-style speaker + timestamp headers with deterministic IDs', () => {
    const input = '﻿Speaker 1  00:00:03\r\nWe want music in the kitchen.\r\n\r\nSpeaker 2  00:00:15\r\nHow many rooms?';
    const a = segmentTranscript(input);
    const b = segmentTranscript(input);
    expect(a).toEqual(b);
    expect(a.format).toBe('text');
    expect(a.segments.map((s) => [s.id, s.speaker, s.start, s.text])).toEqual([
      ['S0001', 'Speaker 1', '00:00:03', 'We want music in the kitchen.'],
      ['S0002', 'Speaker 2', '00:00:15', 'How many rooms?'],
    ]);
  });

  it('strips SRT numbering/timing and tags but keeps timestamps, speakers and words', () => {
    const srt = '1\n00:00:01,000 --> 00:00:04,000\nJordan: <i>We need</i> Wi-Fi upstairs.\n\n2\n00:00:04,500 --> 00:00:06,000\nJordan: And cameras.\n\n3\n00:00:07,000 --> 00:00:09,000\n{\\an8}Pat: Got it.';
    const { format, segments } = segmentTranscript(srt);
    expect(format).toBe('srt');
    expect(segments).toEqual([
      { id: 'S0001', speaker: 'Jordan', start: '00:00:01,000', end: '00:00:06,000', text: 'We need Wi-Fi upstairs. And cameras.' },
      { id: 'S0002', speaker: 'Pat', start: '00:00:07,000', end: '00:00:09,000', text: 'Got it.' },
    ]);
    expect(segments.some((s) => /-->|^\d+$/.test(s.text))).toBe(false);
  });

  it('skips VTT header/NOTE/STYLE blocks, strips voice/class tags, keeps cue text that starts with NOTE', () => {
    const vtt = 'WEBVTT - call\n\nNOTE\nThis metadata must not appear\n\nSTYLE\n::cue { color: red }\n\ncue-1\n00:00:01.000 --> 00:00:04.000 align:start\n<v Jordan>We want <c.loud>two</c> TVs</v>\n\n00:00:05.000 --> 00:00:07.000\n<v Pat>NOTE that the den is small.';
    const { format, segments } = segmentTranscript(vtt);
    expect(format).toBe('vtt');
    expect(segments.map((s) => s.text)).toEqual(['We want two TVs', 'NOTE that the den is small.']);
    expect(segments.map((s) => s.speaker)).toEqual(['Jordan', 'Pat']);
    expect(JSON.stringify(segments)).not.toContain('metadata must not appear');
    expect(JSON.stringify(segments)).not.toContain('color: red');
  });

  it('keeps plain text that begins with NOTE as content', () => {
    const { segments } = segmentTranscript('NOTE the client wants outdoor speakers next spring.\n\nSecond paragraph about cameras.');
    expect(segments[0].text).toBe('NOTE the client wants outdoor speakers next spring.');
    expect(segments).toHaveLength(2);
  });

  it('splits long paragraphs on whitespace into ~1,200-character segments', () => {
    const para = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const { segments } = segmentTranscript(para);
    expect(segments.length).toBeGreaterThan(1);
    for (const s of segments) expect(s.text.length).toBeLessThanOrEqual(1200);
    expect(segments.map((s) => s.text).join(' ')).toBe(para);
    expect(splitOnWhitespace('a'.repeat(2500), 1200).every((c) => c.length <= 1200)).toBe(true);
  });

  it('matches evidence with documented whitespace/quote normalization only', () => {
    const seg = { speaker: 'Morgan', text: 'We’d like   one pair of\nthe in-ceiling speakers.' };
    expect(evidenceOccursIn(seg, "We'd like one pair of the in-ceiling speakers")).toBe(true);
    expect(evidenceOccursIn(seg, 'Morgan: We’d like one pair')).toBe(true);
    expect(evidenceOccursIn(seg, 'we’d like one pair')).toBe(false); // case-sensitive
    expect(evidenceOccursIn(seg, 'two pairs')).toBe(false);
    expect(evidenceOccursIn(seg, 'We')).toBe(false); // too short to be evidence
  });

  it('segments the fictional demo transcript', () => {
    const { segments } = segmentTranscript(DEMO_TRANSCRIPT);
    expect(segments.length).toBeGreaterThan(15);
    expect(segments[0]).toMatchObject({ id: 'S0001', speaker: 'Alex (ProTech)', start: '00:00:04' });
  });
});

async function setup() {
  const env = await makeEnv();
  const owner = await makeOwner(env);
  const clientId = (await run(env, owner, { type: 'client.save', client: { name: 'TEST Rivera Family' } })).selectedId!;
  const opportunityId = (await run(env, owner, { type: 'opportunity.create', clientId, name: 'TEST Rivera AV' })).selectedId!;
  return { env, owner, clientId, opportunityId };
}

describe('transcript import API', () => {
  it('imports, lists, dedupes identical sources and rejects changed content for the same source', async () => {
    const { env, owner, opportunityId } = await setup();
    const body = { opportunityId, title: DEMO_TRANSCRIPT_TITLE, sourceKind: 'plaud-export', sourceId: DEMO_TRANSCRIPT_SOURCE_ID, transcript: DEMO_TRANSCRIPT };
    const first = await api(env, owner, 'POST', '/api/proposal-assistant', body);
    expect(first.status).toBe(201);
    expect(first.body.deduplicated).toBe(false);
    expect(first.body.session.segments[0].id).toBe('S0001');
    expect(first.body.session.status).toBe('imported');
    const again = await api(env, owner, 'POST', '/api/proposal-assistant', body);
    expect(again.status).toBe(200);
    expect(again.body.deduplicated).toBe(true);
    expect(again.body.session.id).toBe(first.body.session.id);
    // Same Plaud recording via MCP import shares the identity.
    const viaMcpKind = await api(env, owner, 'POST', '/api/proposal-assistant', { ...body, sourceKind: 'plaud-mcp' });
    expect(viaMcpKind.body.session.id).toBe(first.body.session.id);
    const changed = await api(env, owner, 'POST', '/api/proposal-assistant', { ...body, transcript: DEMO_TRANSCRIPT + '\nExtra line added later.' });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('source_content_mismatch');
    const v2 = await api(env, owner, 'POST', '/api/proposal-assistant', { ...body, sourceId: `${DEMO_TRANSCRIPT_SOURCE_ID}:v2`, transcript: DEMO_TRANSCRIPT + '\nExtra line added later.' });
    expect(v2.status).toBe(201);
    const list = await api(env, owner, 'GET', '/api/proposal-assistant');
    expect(list.status).toBe(200);
    expect(list.body.sessions).toHaveLength(2);
    expect(list.body.ai.status).toBe('setup_required');
    const detail = await api(env, owner, 'GET', `/api/proposal-assistant/${first.body.session.id}`);
    expect(detail.body.transcript).toBe(DEMO_TRANSCRIPT);
  });

  it('dedupes pasted text without a source ID by content', async () => {
    const { env, owner, opportunityId } = await setup();
    const body = { opportunityId, title: 'Notes', sourceKind: 'pasted', transcript: LONG_TEXT };
    const a = await api(env, owner, 'POST', '/api/proposal-assistant', body);
    const b = await api(env, owner, 'POST', '/api/proposal-assistant', { ...body, title: 'Same notes again' });
    expect(b.body.session.id).toBe(a.body.session.id);
    const c = await api(env, owner, 'POST', '/api/proposal-assistant', { ...body, transcript: LONG_TEXT + ' Also cameras.' });
    expect(c.body.session.id).not.toBe(a.body.session.id);
  });

  it('validates length, opportunity ownership and closed opportunities', async () => {
    const { env, owner, opportunityId } = await setup();
    const short = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'x', sourceKind: 'pasted', transcript: 'too short' });
    expect(short.status).toBe(422);
    const transcript = 'Discuss wiring. '.repeat(8_000) + 'Keep the existing projector.';
    const long = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'x', sourceKind: 'pasted', transcript });
    expect(long.status).toBe(201);
    const detail = await api(env, owner, 'GET', '/api/proposal-assistant/' + long.body.session.id);
    expect(detail.body.transcript).toBe(transcript);
    expect(detail.body.segments.at(-1).text).toContain('Keep the existing projector.');
    const other = await makeOwner(env);
    const cross = await api(env, other, 'POST', '/api/proposal-assistant', { opportunityId, title: 'x', sourceKind: 'pasted', transcript: LONG_TEXT });
    expect(cross.status).toBe(404);
    await run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'lost' });
    const closed = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'x', sourceKind: 'pasted', transcript: LONG_TEXT });
    expect(closed.status).toBe(409);
    const badKind = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'x', sourceKind: 'audio', transcript: LONG_TEXT });
    expect(badKind.status).toBe(422);
  });

  it('isolates tenants: another owner cannot read, analyze or link a transcript', async () => {
    const { env, owner, opportunityId } = await setup();
    const t = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'T', sourceKind: 'pasted', transcript: LONG_TEXT });
    const other = await makeOwner(env);
    const id = t.body.session.id;
    expect((await api(env, other, 'GET', `/api/proposal-assistant/${id}`)).status).toBe(404);
    expect((await api(env, other, 'POST', `/api/proposal-assistant/${id}/analyze`, {})).status).toBe(404);
    expect((await api(env, other, 'PATCH', `/api/proposal-assistant/${id}`, { quoteId: 'qt_x' })).status).toBe(404);
    expect((await api(env, other, 'GET', '/api/proposal-assistant')).body.sessions).toHaveLength(0);
    expect((await api(env, null, 'GET', '/api/proposal-assistant')).status).toBe(401);
  });

  it('PATCH link refuses quotes that were not created from the transcript', async () => {
    const { env, owner, opportunityId } = await setup();
    const t = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'T', sourceKind: 'pasted', transcript: LONG_TEXT });
    const quoteId = (await run(env, owner, { type: 'quote.create', opportunityId })).selectedId!;
    const r = await api(env, owner, 'PATCH', `/api/proposal-assistant/${t.body.session.id}`, { quoteId });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('link_not_allowed');
  });
});

describe('quote.from-transcript', () => {
  function fakeAnalysis(productId: string, needsPriceId: string): TranscriptAnalysis {
    return {
      title: 'TEST Rivera AV',
      summary: 'Music, Wi-Fi and cameras.',
      scope: 'Supply and install the audio and network systems discussed.',
      assumptions: ['Existing wiring is reusable'],
      exclusions: ['Patio audio'],
      questions: ['Dining room dimmer?'],
      requirements: [{ description: 'Kitchen music', sourceRefs: [{ segmentId: 'S0001', quote: 'music in the kitchen', timestamp: '', speaker: '' }], verified: true }],
      proposedItems: [
        {
          description: 'Amp',
          catalogProductId: productId,
          quantity: 1,
          location: 'Kitchen',
          system: 'Audio',
          rationale: 'Asked for',
          confidence: 'high',
          sourceRefs: [],
          verified: true,
          product: { id: productId, name: 'Amp', manufacturer: 'TestCo', model: '', sku: 'A', priceCents: 69_900, pricingStatus: 'verified', imageUrl: '' },
          flags: [],
        },
        {
          description: 'Mystery device',
          catalogProductId: null,
          quantity: 2,
          location: '',
          system: '',
          rationale: '',
          confidence: 'low',
          sourceRefs: [],
          verified: false,
          product: null,
          flags: [],
        },
        {
          description: 'Unpriced',
          catalogProductId: needsPriceId,
          quantity: 1,
          location: '',
          system: '',
          rationale: '',
          confidence: 'medium',
          sourceRefs: [],
          verified: true,
          product: { id: needsPriceId, name: 'Unpriced', manufacturer: '', model: '', sku: 'U', priceCents: 0, pricingStatus: 'needs_price', imageUrl: '' },
          flags: [],
        },
      ],
      warnings: [],
      generatedAt: '2026-11-18T15:00:00.000Z',
      provider: { provider: 'test', model: 'fixture' },
      candidateCount: 1,
    };
  }

  it('creates exactly one linked draft from selected matched+quantified items using catalog prices', async () => {
    const { env, owner, opportunityId } = await setup();
    const productId = await addProduct(env, owner, { priceCents: 69_900, costCents: 40_000 });
    const needsPriceId = await addProduct(env, owner, { pricingStatus: 'needs_price', priceCents: 0, sku: 'U-1' });
    const t = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'T', sourceKind: 'pasted', transcript: LONG_TEXT });
    const tid = t.body.session.id;
    // Analysis fixture saved through the lease path (test fixture, not a model response).
    const { leaseId } = await acquireAnalysisLease(env.ctx, owner.tenantId, tid);
    expect(await completeAnalysis(env.ctx, owner.tenantId, tid, leaseId, fakeAnalysis(productId, needsPriceId))).toBe(true);

    await expect(run(env, owner, { type: 'quote.from-transcript', transcriptId: tid, selectedItems: [1] })).rejects.toThrow(/catalog match/);
    await expect(run(env, owner, { type: 'quote.from-transcript', transcriptId: tid, selectedItems: [2] })).rejects.toThrow(/catalog match|needs_price/);

    const out = await run(env, owner, { type: 'quote.from-transcript', transcriptId: tid, selectedItems: [0] }, { requestId: 'studio-draft-0001' });
    const quote = (await ws(env, owner)).quotes.find((q) => q.id === out.selectedId)!;
    expect(quote.sourceTranscriptId).toBe(tid);
    expect(quote.lines).toHaveLength(1);
    expect(quote.lines[0]).toMatchObject({ productId, priceCents: 69_900, costCents: 40_000, location: 'Kitchen', system: 'Audio', quantity: 1 });
    expect(quote.exclusions).toContain('Patio audio');
    const detail = await api(env, owner, 'GET', `/api/proposal-assistant/${tid}`);
    expect(detail.body.status).toBe('applied');
    expect(detail.body.appliedQuoteId).toBe(quote.id);
    // Replay of the same request returns the same draft; a second draft is refused.
    const replay = await run(env, owner, { type: 'quote.from-transcript', transcriptId: tid, selectedItems: [0] }, { requestId: 'studio-draft-0001' });
    expect(replay.replayed).toBe(true);
    expect(replay.selectedId).toBe(quote.id);
    await expect(run(env, owner, { type: 'quote.from-transcript', transcriptId: tid, selectedItems: [0] })).rejects.toThrow(/already created draft/);
    expect((await ws(env, owner)).quotes.filter((q) => q.sourceTranscriptId === tid)).toHaveLength(1);
    // PATCH with the real linked quote is an allowed no-op confirmation.
    const link = await api(env, owner, 'PATCH', `/api/proposal-assistant/${tid}`, { quoteId: quote.id });
    expect(link.status).toBe(200);
  });

  it('refuses to draft before an analysis exists', async () => {
    const { env, owner, opportunityId } = await setup();
    const t = await api(env, owner, 'POST', '/api/proposal-assistant', { opportunityId, title: 'T', sourceKind: 'pasted', transcript: LONG_TEXT });
    await expect(run(env, owner, { type: 'quote.from-transcript', transcriptId: t.body.session.id, selectedItems: [0] })).rejects.toThrow(/Analyze/);
  });
});
