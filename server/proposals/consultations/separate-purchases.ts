// Require an actual package name. A family, room, model-generated system
// or option note alone cannot connect two purchases.
function packageName(subject?: string) {
  const name = subject?.replace(/^the /, '');
  return name && /^[\w '-]{2,60} (?:package|system|bundle)$/.test(name) &&
    !/\b(?:the|this|that|our|your|my|a|an|it|any|all|same|another|and|or|for|with|to|optional)\b/.test(name)
    ? name : undefined;
}

// A technician listing components is not a customer changing their mind.
// An anonymous speaker may revise their own instruction, never another's.
function speaker(raw: string, source: string) {
  const at = raw.indexOf(source);
  if (at < 0 || at !== raw.lastIndexOf(source)) return;
  const line = raw.slice(raw.lastIndexOf('\n', at) + 1, at + source.length);
  const role = /^\s*(?:\[?[\d:.]+\]?\s*)?([\w '-]{1,32}):/i.exec(line)?.[1].toLowerCase();
  if (!role) return 'unspecified';
  if (/^(?:client|homeowner|customer|owner)$/.test(role)) return 'customer';
  if (/^speaker *\d+$/.test(role)) return role;
}

// Only a whole, independent instruction can move work off the base.
// An explicit package assignment can precede or follow the decision.
export function separatePurchases(speech: string[], raw: string) {
  const choices = new Map<string, string>();
  const members = new Map<string, string>();
  const separate = new Set<string>();
  for (const source of speech) {
    if (source.length > 400 || !/\b(?:package|system|bundle|separate|optional)\b/i.test(source)) continue;
    const s = source.toLowerCase().replace(/^(?:customer|client|homeowner|owner|installer|technician|consultant|sales|protech):\s*/, '').replace(/[’‘]/g, "'")
      .replace(/^(?:(?:yes|actually|please|instead|on second thought)[, ]+)*/, '').replace(/[.!]$/, '');
    if (/[?;]|\b(?:if|unless|maybe|could|might|not|no|never|don't|would|but|except|however|shared|instead|rather than|skip|cancel|remove|exclude|forget|leave out)\b/.test(s)) continue;
    const add = /^(?:put|add|include) (.+?) (?:back )?(?:in|on|to) (?:the )?(?:main|base|primary) (?:quote|estimate|proposal)$/.exec(s);
    if (add) {
      const label = packageName(add[1]);
      const by = speaker(raw, source);
      if (label && by && (by === 'customer' || by === choices.get(label))) choices.delete(label);
      continue;
    }
    if (/\b(?:(?:main|base|primary) (?:quote|proposal|estimate|job)|also|alongside|plus|while|remainder|rest of)\b/.test(s)) continue;
    const option = /^(?:give|send|make|prepare) (?:me |us )?a separate (?:quote|estimate|proposal) for (.+)$/.exec(s)
      ?? /^(?:put|quote|show|keep|include|offer|add) (.+?) (?:on a separate (?:quote|proposal|estimate)|as a separate option|as an option)$/.exec(s)
      ?? /^(.+?) (?:is|should be) (?:optional|a separate (?:quote|estimate|proposal))$/.exec(s);
    const named = packageName(option?.[1] ?? /^quote (.+) separately$/.exec(s)?.[1]);
    if (named) {
      const by = speaker(raw, source);
      if (by) {
        choices.set(named, by);
        members.set(source, named);
      }
      continue;
    }
    if (option || /^(?:for|on|in) (?:a|the) separate (?:quote|estimate|proposal)[, :]+/.test(s)) {
      separate.add(source);
      continue;
    }
    const assignment = /^(?:for|in|as part of) (.+?)[,:] /.exec(s) ?? /^(.+?) (?:includes|needs|gets|requires) /.exec(s);
    const label = packageName(assignment?.[1]);
    if (label) members.set(source, label);
  }
  for (const [source, label] of members) if (choices.has(label)) separate.add(source);
  return separate;
}
