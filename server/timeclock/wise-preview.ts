import { z } from "zod";

const id = z.number().int().positive().safe();
const profiles = z.array(z.object({ id, type: z.string() }));
const recipient = z.object({
  id, profileId: id, active: z.literal(true), currency: z.literal("USD"),
  name: z.object({ fullName: z.string().trim().min(1).max(200) }),
});
const quote = z.object({
  profile: id, targetAccount: id.optional(), sourceCurrency: z.literal("USD"), targetCurrency: z.literal("USD"),
  targetAmount: z.number(), payOut: z.string().min(1),
  paymentOptions: z.array(z.object({
    payIn: z.string(), payOut: z.string(), disabled: z.boolean(),
  }).passthrough()),
});
const balance = z.object({
  sourceCurrency: z.literal("USD"), targetCurrency: z.literal("USD"),
  sourceAmount: z.number(), targetAmount: z.number(),
  price: z.object({ total: z.object({ value: z.object({ amount: z.number(), currency: z.literal("USD") }) }) }),
});

function validMoney(amount: number) {
  return Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) &&
    Math.round(amount * 100) / 100 === amount;
}

/** A price estimate only. The recipient ID must come from the saved worker link, never browser input. */
export async function wisePreview(recipientId: number, currency: string, amount: number) {
  if (!id.safeParse(recipientId).success || currency !== "USD" || !validMoney(amount) || amount === 0)
    throw new Error("Select a saved USD recipient and a positive dollar amount with at most two decimal places.");
  const token = process.env.WISE_API_TOKEN?.trim();
  if (!token) throw new Error("Wise Business is not connected.");
  const signal = AbortSignal.timeout(15_000);
  async function request(path: string, payload?: object): Promise<unknown> {
    try {
      const response = await fetch("https://api.wise.com/2026Q4" + path, {
        method: payload ? "POST" : "GET", redirect: "error", cache: "no-store", signal,
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (response.ok) return await response.json();
    } catch { /* Never expose provider payloads, request headers or network errors. */ }
    throw new Error("Wise could not provide a preview. Check the connection and try again.");
  }

  const selected = process.env.WISE_BUSINESS_PROFILE_ID?.trim();
  const list = profiles.safeParse(await request("/profiles"));
  const businesses = list.success ? list.data.filter(p => p.type === "BUSINESS" &&
    (selected === undefined || String(p.id) === selected)) : [];
  if (businesses.length !== 1) throw new Error("Choose one verified Wise Business profile.");
  const profileId = businesses[0].id;
  const account = recipient.safeParse(await request("/accounts/" + recipientId));
  if (!account.success || account.data.profileId !== profileId || account.data.id !== recipientId)
    throw new Error("Verify the active USD recipient on this Wise Business profile.");

  const result = quote.safeParse(await request("/profiles/" + profileId + "/quotes", {
    sourceCurrency: currency, targetCurrency: currency, targetAmount: amount,
    targetAccount: recipientId, preferredPayIn: "BALANCE",
  }));
  const mismatch = "Wise could not confirm the exact USD amount and balance fee.";
  if (!result.success || result.data.profile !== profileId || result.data.targetAmount !== amount ||
      (result.data.targetAccount !== undefined && result.data.targetAccount !== recipientId)) throw new Error(mismatch);
  const options = result.data.paymentOptions.filter(o =>
    !o.disabled && o.payIn === "BALANCE" && o.payOut === result.data.payOut);
  const option = balance.safeParse(options[0]);
  if (options.length !== 1 || !option.success || option.data.targetAmount !== amount) throw new Error(mismatch);
  // Wise's all-in price includes taxes and discounts omitted from the fee summary.
  const fee = option.data.price.total.value.amount;
  const { sourceAmount, targetAmount } = option.data;
  if (!validMoney(sourceAmount) || !validMoney(fee) ||
      Math.round(sourceAmount * 100) !== Math.round(targetAmount * 100) + Math.round(fee * 100)) throw new Error(mismatch);
  return { sourceAmount, targetAmount, fee, method: "BALANCE", currency, recipientName: account.data.name.fullName };
}
