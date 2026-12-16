// The app's Wise client (server/wise.ts), cut down for ProTech OS. Kept: the business profile, saved
// recipients, quotes (fee and rate for "Pay via Wise") and creating a recipient (only once outbound sends are
// switched on, see routes.ts). Removed (audit A-TCK-20/28, Q4): creating, funding and checking transfers,
// createQuoteByTarget and getAccountRequirements: ProTech OS never sends money through Wise.
// WISE_API_TOKEN is read when used; without it nothing is called.

const WISE_API_URL = "https://api.wise.com";

function getHeaders() {
  return {
    "Authorization": `Bearer ${process.env.WISE_API_TOKEN}`,
    "Content-Type": "application/json",
  };
}

export async function getWiseProfile(): Promise<{ id: number; type: string } | null> {
  if (!isWiseConfigured()) return null;
  try {
    const res = await fetch(`${WISE_API_URL}/v2/profiles`, { headers: getHeaders(), redirect:"error", signal:AbortSignal.timeout(10000) });
    if (!res.ok) {
      console.error("Failed to get Wise profiles:", res.status);
      return null;
    }
    const profiles = await res.json();
    const selected = process.env.WISE_BUSINESS_PROFILE_ID?.trim();
    const matches = profiles.filter((p: any) => p.type === "BUSINESS" && Number.isSafeInteger(p.id) && p.id > 0 &&
      (selected === undefined || String(p.id) === selected));
    return matches.length === 1 ? {id:matches[0].id, type:"BUSINESS"} : null;
  } catch (error) {
    console.error("Error fetching Wise profiles:", error);
    return null;
  }
}

export async function createQuote(profileId: number, amount: number, sourceCurrency: string = "USD", targetCurrency: string = "USD", payOut?: string) {
  const body: any = {
    sourceCurrency,
    targetCurrency,
    sourceAmount: amount,
  };
  if (payOut) {
    body.payOut = payOut;
  }
  const res = await fetch(`${WISE_API_URL}/v3/profiles/${profileId}/quotes`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Failed to create Wise quote: ${res.status} - ${errorText}`);
  }
  return res.json();
}

export async function createRecipient(profileId: number, recipientData: {
  accountHolderName: string;
  currency: string;
  type: string;
  details: Record<string, any>;
}) {
  const res = await fetch(`${WISE_API_URL}/v1/accounts`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify({
      profile: profileId,
      accountHolderName: recipientData.accountHolderName,
      currency: recipientData.currency,
      type: recipientData.type,
      details: recipientData.details,
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to create Wise recipient: ${res.status}`);
  }
  return res.json();
}

export async function getRecipients(profileId: number, currency?: string) {
  let url = `${WISE_API_URL}/v1/accounts?profile=${profileId}`;
  if (currency) url += `&currency=${currency}`;
  const res = await fetch(url, { headers: getHeaders() });
  if (!res.ok) {
    throw new Error(`Failed to list Wise recipients: ${res.status}`);
  }
  return res.json();
}

export function isWiseConfigured(): boolean {
  return !!process.env.WISE_API_TOKEN;
}
