import { expect, it } from 'vitest';
import { quoteWithdrawalReason } from '../../server/proposals/consultations/quote-withdrawal';

const order = 'Installer: The den has room for a second display.\nClient: Please add the second display to the proposal.';
const changed = order + '\nClient: Cancel the entire order.';

it.each([
  changed,
  order + ' Actually, please cancel everything.',
  'Owner: Supply two speakers for the kitchen. Owner: Call off this whole order.',
  '[01:20] Speaker 2: Include the rack.\n[01:23] Speaker 2: Cancel the full order we just discussed.',
])('holds a buyer withdrawing the purchase being discussed (%#)', (text) => {
  expect(quoteWithdrawalReason(text)).toMatch(/withdrawn/i);
});

it.each([
  'Client: Cancel everything.',
  'Buyer: Cancel the entire order.',
  'Client: I already ordered the lights from a different company. Cancel the entire order.',
  'Client: Please add the keypad to my previous order. Cancel the whole order.',
  order + '\nClient: How about the order for my other property? Cancel everything.',
  order + '\nInstaller: Cancel everything.',
  order + '\nClient: Cancel the entire purchase order.',
  order + '\nClient: Cancel the entire order for the garage.',
  order + '\nClient: Cancel everything except the amplifier.',
  order + '\nClient: Cancel everything if my house sells.',
  order + '\nClient: What happens if we cancel everything?',
  order + '\nClient: I told the store, “Cancel the whole order.”',
  order + '\nClient: Do not cancel the whole order.',
  changed + ' Quote the labor.',
  changed + ' We only need labor.',
  changed + ' I still need a price comparison.',
  changed + ' Please compare the prices.',
  changed + ' Quote the installation only.',
  changed + '\nClient: Please give me a price comparison.',
  changed + '\nClient: We still need a quote for the wiring.',
  changed + '\nClient: Actually, please resume the quote.',
])('preserves independent quotes and narrower instructions (%#)', (text) => {
  expect(quoteWithdrawalReason(text)).toBeNull();
});

it('preserves stronger holds, seller boundaries and explicit reopening', () => {
  expect(quoteWithdrawalReason(changed + '\nInstaller: Please prepare a quote.')).toMatch(/withdrawn/i);
  expect(quoteWithdrawalReason(changed + '\nOwner: Just quote the wiring at the other house.')).toMatch(/withdrawn/i);
  expect(quoteWithdrawalReason(changed + ' We only need labor at the other house.')).toMatch(/withdrawn/i);
  expect(quoteWithdrawalReason(changed + ' Cancel the whole quote. Quote the labor.')).toMatch(/withdrawn/i);
  expect(quoteWithdrawalReason(changed, 'Client confirmed they want the quote.')).toBeNull();
});
