// Where the Origin engine lives inside the one "Speaker & amp calculator" page (plan 5.11). The old /origin/...
// addresses redirect here; the public shared view stays at /origin/shared/<token> (links already sent).
export const ORIGIN_BASE = "/calculator/origin";
export const originPath = (section = "") => (section ? `${ORIGIN_BASE}/${section}` : ORIGIN_BASE);
