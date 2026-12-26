import { Input as KitInput } from '@/components/ui/input';
import './catalog-components.css';
import { ImagePlus, Link2, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { isSafeImageUrl } from '@shared/proposals/schemas';
import { apiFetch, errorMessage } from '../../lib/api';
import { Button, Input, ProductThumb } from '../ui';

export interface UploadedAsset {
  id: string;
  url: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

const ACCEPT = 'image/png,image/jpeg,image/webp';
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Image picker: upload a PNG/JPEG/WebP (≤5 MB, authenticated, stored privately) or paste an HTTPS URL.
 * Reusable for product photos, company logos and proposal covers.
 */
export function ImageUpload({
  value,
  onChange,
  label,
  hint,
  alt = 'Selected image',
  disabled,
}: {
  value: string;
  onChange: (url: string) => void;
  label: string;
  hint?: string;
  alt?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);

  const upload = async (file: File) => {
    setError(null);
    if (file.size > MAX_BYTES) {
      setError('Images must be 5 MB or smaller.');
      return;
    }
    if (!ACCEPT.split(',').includes(file.type)) {
      setError('Choose a PNG, JPEG or WebP image.');
      return;
    }
    setPending(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const asset = await apiFetch<UploadedAsset>('/api/assets', { method: 'POST', body: fd });
      onChange(asset.url);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const commitUrl = () => {
    if (urlDraft === null) return;
    const v = urlDraft.trim();
    if (v && !isSafeImageUrl(v)) {
      setError('Use an HTTPS image URL (javascript:, data: and protocol-relative links are not allowed).');
      return;
    }
    setError(null);
    onChange(v);
    setUrlDraft(null);
  };

  return (
    <div className="field">
      <span className="field-label" id={`${id}-label`}>
        {label}
      </span>
      <div className="img-upload" aria-labelledby={`${id}-label`} role="group">
        <ProductThumb src={value} alt={alt} size="l" />
        <div className="stack grow" style={{ gap: 8 }}>
          <div className="row">
            <KitInput ref={fileRef} id={`${id}-file`} type="file" accept={ACCEPT} variant="file-trigger" disabled={disabled || pending} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <Button size="s" icon={<ImagePlus aria-hidden />} pending={pending} disabled={disabled} onClick={() => fileRef.current?.click()}>
              {value ? 'Replace photo' : 'Upload photo'}
            </Button>
            <Button size="s" variant="ghost" icon={<Link2 aria-hidden />} disabled={disabled || pending} onClick={() => setUrlDraft(value.startsWith('/') ? '' : value)}>
              Use URL
            </Button>
            {value && (
              <Button size="s" variant="ghost" icon={<Trash2 aria-hidden />} disabled={disabled || pending} onClick={() => onChange('')}>
                Remove
              </Button>
            )}
          </div>
          {urlDraft !== null && (
            <div className="row">
              <Input
                sizeVariant="s"
                className="grow"
                aria-label={`${label} URL`}
                placeholder="https://manufacturer.example/product.png"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitUrl();
                  } else if (e.key === 'Escape') setUrlDraft(null);
                }}
                autoFocus
              />
              <Button size="s" onClick={commitUrl}>
                Apply
              </Button>
              <Button size="s" variant="ghost" onClick={() => setUrlDraft(null)}>
                Cancel
              </Button>
            </div>
          )}
          <span className="field-hint">{hint ?? 'PNG, JPEG or WebP up to 5 MB, or an HTTPS link to the exact device photo.'}</span>
          {value && <span className="xs muted truncate" title={value}>{value.startsWith('/api/assets/') ? 'Uploaded image (private to your workspace)' : value}</span>}
          {error && (
            <span className="field-error" role="alert">
              {error}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
