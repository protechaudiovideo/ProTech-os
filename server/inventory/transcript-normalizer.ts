const NORMALIZATIONS: Array<{
  pattern: RegExp;
  replacement: string | ((match: string, ...groups: string[]) => string);
}> = [
  { pattern: /\blv\s*ones?\b/gi, replacement: "LV1" },
  { pattern: /\blv\s*won\b/gi, replacement: "LV1" },
  { pattern: /\blv\s*1s?\b/gi, replacement: "LV1" },
  { pattern: /\blv\s*twos?\b/gi, replacement: "LV2" },
  { pattern: /\blv\s*2s?\b/gi, replacement: "LV2" },
  { pattern: /\blv\s*threes?\b/gi, replacement: "LV3" },
  { pattern: /\blv\s*3s?\b/gi, replacement: "LV3" },
  
  { pattern: /\bap\s*ones?\b/gi, replacement: "AP1" },
  { pattern: /\bap\s*won\b/gi, replacement: "AP1" },
  { pattern: /\bap\s*1s?\b/gi, replacement: "AP1" },
  { pattern: /\bap\s*twos?\b/gi, replacement: "AP2" },
  { pattern: /\bap\s*2s?\b/gi, replacement: "AP2" },
  
  { pattern: /\bcat\s*five\s*e\b/gi, replacement: "cat5e" },
  { pattern: /\bcat\s*5\s*e\b/gi, replacement: "cat5e" },
  { pattern: /\bcat\s*five\b/gi, replacement: "cat5" },
  { pattern: /\bcat\s*5\b/gi, replacement: "cat5" },
  { pattern: /\bcat\s*six\s*a\b/gi, replacement: "cat6a" },
  { pattern: /\bcat\s*6\s*a\b/gi, replacement: "cat6a" },
  { pattern: /\bcat\s*six\b/gi, replacement: "cat6" },
  { pattern: /\bcat\s*6\b/gi, replacement: "cat6" },
  { pattern: /\bcat\s*seven\b/gi, replacement: "cat7" },
  { pattern: /\bcat\s*7\b/gi, replacement: "cat7" },
  
  { pattern: /\br\s*j\s*forty[\s-]*five\b/gi, replacement: "RJ45" },
  { pattern: /\brj\s*45s?\b/gi, replacement: "RJ45" },
  { pattern: /\br\s*j\s*eleven\b/gi, replacement: "RJ11" },
  { pattern: /\brj\s*11s?\b/gi, replacement: "RJ11" },
  
  { pattern: /\bhdmi\s*one\b/gi, replacement: "HDMI1" },
  { pattern: /\bhdmi\s*two\b/gi, replacement: "HDMI2" },
  { pattern: /\bh\s*d\s*m\s*i\b/gi, replacement: "HDMI" },
  
  { pattern: /\busb\s*a\b/gi, replacement: "USB-A" },
  { pattern: /\busb\s*c\b/gi, replacement: "USB-C" },
  { pattern: /\bu\s*s\s*b\b/gi, replacement: "USB" },
  
  { pattern: /\bsixteen[\s/]*two\b/gi, replacement: "16/2" },
  { pattern: /\b16[\s/]*2\b/gi, replacement: "16/2" },
  { pattern: /\beighteen[\s/]*two\b/gi, replacement: "18/2" },
  { pattern: /\b18[\s/]*2\b/gi, replacement: "18/2" },
  { pattern: /\bfourteen[\s/]*two\b/gi, replacement: "14/2" },
  { pattern: /\b14[\s/]*2\b/gi, replacement: "14/2" },
  { pattern: /\btwelve[\s/]*two\b/gi, replacement: "12/2" },
  { pattern: /\b12[\s/]*2\b/gi, replacement: "12/2" },
  { pattern: /\bten[\s/]*two\b/gi, replacement: "10/2" },
  { pattern: /\b10[\s/]*2\b/gi, replacement: "10/2" },
  
  { pattern: /\bfourteen[\s/]*four\b/gi, replacement: "14/4" },
  { pattern: /\bsixteen[\s/]*four\b/gi, replacement: "16/4" },
  { pattern: /\beighteen[\s/]*four\b/gi, replacement: "18/4" },
  
  { pattern: /\bunified\b/gi, replacement: "UniFi" },
  { pattern: /\buni[\s-]*fi\b/gi, replacement: "UniFi" },
  { pattern: /\byou[\s-]*?nifi\b/gi, replacement: "UniFi" },

  { pattern: /\barachne\b/gi, replacement: "Araknis" },
  { pattern: /\baraknis\b/gi, replacement: "Araknis" },

  { pattern: /\bpoe\s*plus\b/gi, replacement: "PoE+" },
  { pattern: /\bp\s*o\s*e\b/gi, replacement: "PoE" },
  
  { pattern: /\bwap\b/gi, replacement: "WAP" },
  { pattern: /\bptz\b/gi, replacement: "PTZ" },
  { pattern: /\bnvr\b/gi, replacement: "NVR" },
  { pattern: /\bdvr\b/gi, replacement: "DVR" },
  { pattern: /\bav\b/gi, replacement: "AV" },
  { pattern: /\bir\b/gi, replacement: "IR" },
  { pattern: /\bled\b/gi, replacement: "LED" },
  { pattern: /\blcd\b/gi, replacement: "LCD" },
  
  { pattern: /\bone\s*(quarter|fourth)\b/gi, replacement: "1/4" },
  { pattern: /\bhalf\s*inch\b/gi, replacement: '1/2"' },
  { pattern: /\bthree[\s-]*quarters?\b/gi, replacement: "3/4" },
  
  { pattern: /\bone\b/gi, replacement: "1" },
  { pattern: /\btwo\b/gi, replacement: "2" },
  { pattern: /\bthree\b/gi, replacement: "3" },
  { pattern: /\bfour\b/gi, replacement: "4" },
  { pattern: /\bfive\b/gi, replacement: "5" },
  { pattern: /\bsix\b/gi, replacement: "6" },
  { pattern: /\bseven\b/gi, replacement: "7" },
  { pattern: /\beight\b/gi, replacement: "8" },
  { pattern: /\bnine\b/gi, replacement: "9" },
  { pattern: /\bten\b/gi, replacement: "10" },
  { pattern: /\beleven\b/gi, replacement: "11" },
  { pattern: /\btwelve\b/gi, replacement: "12" },
  { pattern: /\bthirteen\b/gi, replacement: "13" },
  { pattern: /\bfourteen\b/gi, replacement: "14" },
  { pattern: /\bfifteen\b/gi, replacement: "15" },
  { pattern: /\bsixteen\b/gi, replacement: "16" },
  { pattern: /\bseventeen\b/gi, replacement: "17" },
  { pattern: /\beighteen\b/gi, replacement: "18" },
  { pattern: /\bnineteen\b/gi, replacement: "19" },
  { pattern: /\btwenty\b/gi, replacement: "20" },
  
  { pattern: /\s+/g, replacement: " " },
];

const PLURAL_SUFFIXES = /([A-Z0-9]+)s\b/gi;

export function normalizeInventoryTranscript(transcript: string): string {
  let normalized = transcript.trim();
  
  for (const { pattern, replacement } of NORMALIZATIONS) {
    if (typeof replacement === "string") {
      normalized = normalized.replace(pattern, replacement);
    } else {
      normalized = normalized.replace(pattern, replacement);
    }
  }
  
  normalized = normalized.replace(PLURAL_SUFFIXES, (match, base) => {
    if (base.match(/[A-Z]+[0-9]+$/i)) {
      return base;
    }
    return match;
  });
  
  return normalized.trim();
}
