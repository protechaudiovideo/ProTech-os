import { speechParams } from '../photoSpeech';

// Use the same vocabulary on a live stream and a recorded tail. Only generic
// product names go in the URL, never a project identifier or customer details.
export function fieldSpeechParams() {
  const params = speechParams();
  for (const name of ['Denon', 'K-array', 'WattBox', 'Araknis', 'UniFi', 'Origin Acoustics', 'Roku', 'Wago']) {
    params.append('keyterm', name);
  }
  params.set('mip_opt_out', 'true');
  return params;
}
