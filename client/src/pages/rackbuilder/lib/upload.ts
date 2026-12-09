import { completeAssetUpload, requestAssetUpload, type Asset, type AssetUploadInputContentType } from '@/pages/rackbuilder/api';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const PROPOSAL_TYPES: Record<string, AssetUploadInputContentType> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
export const PHOTO_TYPES: Record<string, AssetUploadInputContentType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export function extOf(name: string) {
  return (name.split('.').pop() ?? '').toLowerCase();
}

/** Returns the contract content type for the file, or an explanation of why it is not accepted. */
export function checkFile(file: File, allowed: Record<string, AssetUploadInputContentType>): { type: AssetUploadInputContentType } | { error: string } {
  const type = allowed[extOf(file.name)];
  if (!type) return { error: `Unsupported file. Use ${Array.from(new Set(Object.keys(allowed).map((k) => k.toUpperCase()))).join(', ')}.` };
  if (file.size < 1) return { error: 'The file is empty.' };
  if (file.size > MAX_UPLOAD_BYTES) return { error: `The file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 10 MB.` };
  return { type };
}

/** Metadata request, direct PUT of raw bytes to storage, then completion. */
export async function uploadAsset(file: File, type: AssetUploadInputContentType, onStage?: (s: 'requesting' | 'uploading' | 'finishing') => void): Promise<Asset> {
  onStage?.('requesting');
  const { asset, uploadURL } = await requestAssetUpload({ name: file.name.slice(0, 200), size: file.size, contentType: type });
  onStage?.('uploading');
  const put = await fetch(uploadURL, { method: 'PUT', headers: { 'Content-Type': type }, body: file });
  if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);
  onStage?.('finishing');
  return completeAssetUpload(asset.id);
}

/** First-row headers of a CSV file, read locally so the user can map columns by exact name. */
export async function csvHeaders(file: File): Promise<string[]> {
  const text = await file.slice(0, 64 * 1024).text();
  const line = text.replace(/^\uFEFF/, '').split(/\r?\n/)[0] ?? '';
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean).slice(0, 200);
}
