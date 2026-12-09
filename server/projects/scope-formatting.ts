import { normalizeScopeContent } from "@shared/projects/scope-formatting";
import { scopeSourceText } from "@shared/projects/dtools-scope-format";

// Ignore only supported presentation markup; retain wording, punctuation,
// capitalization, numbers, and their order when checking model output. The
// repeated "1." labels used by imported scopes are structural heading numbers.
export function scopeContent(text: string): string {
  return normalizeScopeContent(text);
}

export function preservesScopeWording(source: string, formatted: string): boolean {
  // Markup (HTML tags, entities, markdown markers) is not wording.
  return scopeContent(scopeSourceText(source)) === scopeContent(scopeSourceText(formatted));
}