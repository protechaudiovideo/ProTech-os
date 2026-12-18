// Shared by live dictation and the short recorded retry so equipment names
// and formatting stay consistent even when the live connection drops.
export function speechParams() {
  const params = new URLSearchParams({ model: 'nova-3', language: 'en-US', smart_format: 'true', punctuate: 'true' });
  for (const term of ['Lutron', 'Sonos', 'Control4', 'Cat6', 'HDMI', 'ProTech', 'prewire']) params.append('keyterm', term);
  return params;
}

// Normalize common AV terms in dictated phrases only. Leave ordinary numbers
// alone (e.g. “control four speakers”) unless the context identifies the brand.
export function formatPhotoSpeech(phrase: string) {
  return phrase
    .replace(/\bh[. ]*d[. ]*m[. ]*i\b/gi, 'HDMI')
    .replace(/\bt[. ]*v\b/gi, 'TV')
    .replace(/\ba[. ]*v(?= (?:rack|receiver|system|closet|cabinet|equipment)\b)/gi, 'AV')
    .replace(/\bcat[ -]?(?:six|6)(?:[ -]?a)?\b(?= (?:cables?|wire|jacks?|runs?|ports?|drops?|lines?|outlets?|keystones?|wiring)\b)/gi,
      term => /a$/i.test(term) ? 'Cat6A' : 'Cat6')
    .replace(/\bcontrol[ -]?(?:4|four)\b(?=$|[.,!?]| (?:system|controller|remote|panel|processor|keypad|touch ?screen)\b)/gi, 'Control4')
    .replace(/\bpre[ -]wire(d|s)?\b/gi, 'prewire$1')
    .replace(/\bsonos\b/gi, 'Sonos')
    .replace(/\blutron\b/gi, 'Lutron');
}
