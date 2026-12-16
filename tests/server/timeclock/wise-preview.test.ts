import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { wisePreview } from "../../../server/timeclock/wise-preview";

const business = { id: 11, type: "BUSINESS" };
const personal = { id: 10, type: "PERSONAL" };
const account = { id: 20, profileId: 11, name: { fullName: "Example Recipient" }, currency: "USD", active: true,
  details: { accountNumber: "DO_NOT_SHOW" } };
const option = {
  disabled: false, payIn: "BALANCE", payOut: "BANK_TRANSFER", sourceCurrency: "USD", targetCurrency: "USD",
  sourceAmount: 101.5, targetAmount: 100, fee: { total: 1 },
  price: { total: { value: { amount: 1.5, currency: "USD" } } },
};
const quote = { profile: 11, targetAccount: 20, targetAmount: 100, payOut: "BANK_TRANSFER",
  sourceCurrency: "USD", targetCurrency: "USD", paymentOptions: [option] };
const call = vi.fn<typeof fetch>();
const preview = () => wisePreview(20, "USD", 100);
function respond(...values: unknown[]) {
  for (const value of values) call.mockResolvedValueOnce(Response.json(value));
}
beforeEach(() => {
  vi.stubEnv("WISE_API_TOKEN", "test-only");
  vi.stubEnv("WISE_BUSINESS_PROFILE_ID", undefined);
  vi.stubGlobal("fetch", call.mockReset());
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

test("checks one saved business recipient and requests only a quote for exact net pay", async () => {
  respond([personal, business], account, { ...quote, paymentOptions: [
    { ...option, payIn: "BANK_TRANSFER" }, { ...option, payOut: "SWIFT" }, option,
  ] });
  expect(await preview()).toEqual({ method: "BALANCE", sourceAmount: 101.5, fee: 1.5, currency: "USD",
    targetAmount: 100, recipientName: "Example Recipient" });
  expect(call.mock.calls.map(([url, params]) => [url, params?.method, params?.redirect])).toEqual([
    ["https://api.wise.com/2026Q4/profiles", "GET", "error"],
    ["https://api.wise.com/2026Q4/accounts/20", "GET", "error"],
    ["https://api.wise.com/2026Q4/profiles/11/quotes", "POST", "error"],
  ]);
  expect(JSON.parse(String(call.mock.calls[2][1]?.body))).toEqual({
    sourceCurrency: "USD", targetCurrency: "USD", targetAmount: 100, targetAccount: 20, preferredPayIn: "BALANCE",
  });
});
test("can pin one business among several and accept a zero fee", async () => {
  vi.stubEnv("WISE_BUSINESS_PROFILE_ID", "11");
  respond([{...business,id:9}, business], account, { ...quote, paymentOptions:[
    { ...option, sourceAmount:100, price:{ total:{value:{amount:0,currency:"USD"}} } },
  ] });
  expect((await preview()).fee).toBe(0);
});
test("rejects invalid inputs and missing connection before networking", async () => {
  for (const amount of [NaN, Infinity, -1, 0, 0.111]) await expect(wisePreview(20,"USD",amount)).rejects.toThrow();
  await expect(wisePreview(20,"GBP",1)).rejects.toThrow();
  await expect(wisePreview(-1,"USD",1)).rejects.toThrow();
  vi.stubEnv("WISE_API_TOKEN", undefined);
  await expect(preview()).rejects.toThrow(/not connected/);
  expect(call).not.toHaveBeenCalled();
});
test("never falls back to personal, ambiguous or mismatched business profiles", async () => {
  respond([personal], [business, {...business,id:55}], [business,personal]);
  await expect(preview()).rejects.toThrow(/profile/);
  await expect(preview()).rejects.toThrow(/profile/);
  vi.stubEnv("WISE_BUSINESS_PROFILE_ID","10");
  await expect(preview()).rejects.toThrow(/profile/);
  expect(call).toHaveBeenCalledTimes(3);
});
test.each([{active:false}, {profileId:9}, {id:13}, {currency:"EUR"}, {name:{fullName:" "}}])(
  "rejects an invalid recipient before quoting %j", async patch => {
    respond([business], {...account,...patch});
    await expect(preview()).rejects.toThrow(/recipient/);
    expect(call).toHaveBeenCalledTimes(2);
  });
test.each([{profile:9}, {targetAccount:2}, {targetCurrency:"CAD"}, {targetAmount:98},
  {paymentOptions:[{...option,disabled:true}]}, {paymentOptions:[{...option,sourceAmount:110}]},
  {paymentOptions:[{...option,price:null}]}, {paymentOptions:[option,option]}])(
  "rejects inconsistent or ambiguous USD pricing %j", async patch => {
    respond([business],account,{...quote,...patch});
    await expect(preview()).rejects.toThrow(/exact USD/);
  });
test("redacts raw network errors and provider responses",async()=>{
  call.mockRejectedValueOnce(new Error("DO_NOT_SHOW")).mockResolvedValueOnce(new Response("DO_NOT_SHOW",{status:403}));
  for(let i=0;i<2;i++) await expect(preview()).rejects.toThrow(/^Wise could not provide a preview\. Check the connection and try again\.$/);
});
