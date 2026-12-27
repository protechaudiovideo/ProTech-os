import sharp from 'sharp';
import { applyChoices, ChoiceError, choicesView, sameChoices } from '@shared/proposals/client-choices';
import { LIMITS } from '@shared/proposals/constants';
import { buildCustomerDocument, type CustomerDocument } from '@shared/proposals/document';
import type { ClientPortal } from '@shared/schema';
import type { Db } from '../../db';
import { badRequest, conflict, notFound } from '../../lib/http';
import { getBusinessRules } from '../../rules/store';
import type { AppContext } from '../context';
import { readSharedPublication } from '../os/client-link';
import { os } from '../os/context';
import { proposalDownloadPdf } from '../os/pdf';
import { readAsset, sniffImage } from '../services/assets';
import { contentOf } from '../services/repo';
import { checkChoices, documentForPublication, selectableQuote } from './proposal';

/** Load only tenant-owned assets referenced in this exact published copy.
 * Never fetch arbitrary URL strings, metadata or originals into the PDF. */
async function thumbnails(ctx: AppContext, tenantId: string, doc: CustomerDocument) {
  const pictures = new Map<string, Uint8Array>();
  if (doc.presentation.showImages === false) return pictures;
  const items = [...doc.groups.flatMap(g => g.items), ...doc.options];
  const urls = [...new Set(items.map(i => i.imageUrl))];
  async function thumbnail(url: string) {
    const id = /^\/api\/assets\/([A-Za-z0-9_-]{1,100})$/.exec(url)?.[1];
    if (!id) return;
    try {
      const { bytes } = await readAsset(ctx, tenantId, id);
      if (bytes.length > LIMITS.assetBytes || !sniffImage(bytes)) return;
      const jpeg = await sharp(bytes, { limitInputPixels: 16_000_000 }).rotate()
        .resize(100, 100, { fit: 'contain', background: 'white' })
        .flatten({ background: 'white' }).jpeg({ quality: 85 }).toBuffer();
      pictures.set(url, jpeg);
    } catch {
      // A missing or damaged product photo must not remove the item or its price.
    }
  }
  // Avoid buffering a full catalog of original photos at once.
  for (let i = 0; i < urls.length; i += 3) await Promise.all(urls.slice(i, i + 3).map(thumbnail));
  return pictures;
}

/** Download the current offer with the customer's selections, or an immutable
 * accepted copy. The signed original remains available through the signed file route. */
export async function downloadProposal(db: Db, portal: ClientPortal, publicationId: string, rawChoices?: unknown) {
  const { ctx, tenantId } = await os();
  const { doc, quoteId } = await documentForPublication(db, portal, publicationId);
  const { document: published, s } = await readSharedPublication(ctx, tenantId, doc.customerId!, publicationId);
  if (published.presentation.allowPdfDownload !== true) throw notFound('PDF download unavailable.');
  if (!s.canSign && s.state !== 'accepted') {
    throw conflict('Please reopen the proposal and review it before continuing.', 'cannot_download');
  }
  let document = published;
  if (rawChoices !== undefined) {
    if (!s.canSign) throw conflict('This proposal is already accepted.', 'cannot_change');
    const choices = checkChoices(rawChoices);
    const quote = await selectableQuote(ctx, tenantId, quoteId, published);
    const base = contentOf(quote);
    if (!sameChoices(choicesView(base).current, choices)) {
      try {
        // Use the same choice validation, pricing and allowlist as presentation.
        const content = applyChoices(base, choices, await getBusinessRules(db));
        const { number, version, expiresOn, projectName } = published.proposal;
        document = buildCustomerDocument({
          content, number, version, expiresOn, projectName,
          company: published.preparedBy, client: published.preparedFor,
        });
      } catch (error) {
        if (error instanceof ChoiceError) throw badRequest(error.message, 'invalid_choice');
        throw error;
      }
    }
  }
  const photos = await thumbnails(ctx, tenantId, published);
  const { bytes } = await proposalDownloadPdf(document, photos);
  const number = published.proposal.number.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 72);
  return { bytes, filename: number ? `Proposal-${number}.pdf` : 'Proposal.pdf' };
}
