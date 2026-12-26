import { describe, expect, it } from 'vitest';
import { quoteWithdrawalReason } from '../../server/proposals/consultations/quote-withdrawal';

const withdrawn = expect.stringMatching(/entire quote request was withdrawn/i);
const changeOfPlan = `Client: Let's get the black one from you. Go ahead and include setting that up.
Ben: Do you want to take a bar in the box with you for the next place?
Client: No, cancel the whole job we just talked about. Don't order anything, don't send a proposal and don't come back to install or set anything up. We're leaving this room as it is. I'll start over when I know what we're moving into.
Ben: Understood. I'll drop the whole thing.`;

describe('whole-job cancellations during a consultation', () => {
  it.each([
    changeOfPlan,
    'Client: No, cancel the whole job we just talked about.',
    'Owner: Nope, please call off the entire project we discussed.',
    '[00:22:10] Speaker 2: Actually, let’s scrap the full scope that we just went over.',
    'Buyer: Please cancel the entire job we walked through, and do not send a proposal.',
    "Client: Cancel the whole job, don't order anything or send me a quote.",
    'Owner: Call off the whole project, do not send a bid and do not install anything.',
    'Homeowner: No, we’re calling off the whole project.',
    'Client: No — call the whole job off.',
    'Owner: Cancel all of the work we were just talking about.',
    'Customer: I don’t want to proceed with the entire job we just discussed.',
    'The client called off the whole project.',
    'Ben: The customer cancelled the entire project.',
    'Installer: The entire quote has been cancelled.',
    'The entire job has been cancelled.',
    'Owner: The whole project is off.',
  ])('holds a final decision to stop (%#)', (text) => {
    expect(quoteWithdrawalReason(text)).toEqual(withdrawn);
  });

  it.each([
    'No, do not cancel the whole job we just talked about.',
    'Do not: Cancel the whole job.',
    'I never told him to cancel the whole job.',
    'No, cancel the whole order we just discussed. Quote the labor.',
    "Don't order anything, don't send the proposal yet. We are still reviewing it.",
    'Do not order anything or send me a proposal.',
    'Cancel the installation appointment. I still want a quote.',
    'Cancel the whole job we just discussed for the patio.',
    'Cancel the whole project except for the kitchen.',
    'Cancel the whole job, but still quote the wiring.',
    'If the sale closes, cancel the whole job we just discussed.',
    'If needed: Cancel the entire proposal.',
    'Cancel the whole job we just discussed if the sale closes.',
    'No, cancel the whole job we just discussed?',
    'She said: No, cancel the whole job we just talked about.',
    'Here is an example. “I changed my mind. Cancel the entire project. That is all.”',
    "Client: Here's an example. ‘Don't do it. Cancel the whole job. We’ll call later.’",
    "Client: My neighbor told her contractor 'No. Cancel the whole job. We'll call later.'",
    'Recorder summary: No, cancel the whole job we just talked about.',
    'Ben: Should I write this down? Cancel the whole job we just talked about.',
  ])('leaves partial or hypothetical work alone (%#)', (text) => {
    expect(quoteWithdrawalReason(text)).toBeNull();
  });

  it.each([
    'Owner: On second thought, reinstate the quote.',
    'Client: Actually, don’t cancel the whole job after all.',
    'Client: Please go ahead with the whole project after all.',
    'Client: Instead, just quote the wiring.',
    'Client: But please quote the TV instead.',
    'Client: Please keep the TV on the proposal.',
    'Client: I still want a quote for the speakers.',
  ])('recognizes explicit later quoting instructions (%#)', (tail) => {
    expect(quoteWithdrawalReason(changeOfPlan + '\n' + tail)).toBeNull();
  });

  it.each([
    'Ben: I can still send you the proposal.',
    'Installer: The customer requested a quote.',
    'Installer: Okay. Go ahead and write the quote.',
    'Client: I liked the black one. Maybe next year.',
    'Client: If we stay, go ahead with the project.',
    'Client: Please quote just the wiring if the house falls through.',
    'Client: Please quote just the wiring at the other house.',
    'Client: I still want a quote for a new house.',
    'Client: Just quote nothing.',
    'Client: Just quote "do not send a proposal."',
    'Client: What if I say “Okay. Resume the quote. Go ahead.”?',
    'Recorder summary: Please prepare a quote.',
    'Summary: The caller reconsidered. Client: Resume the quote.',
    'Client: Please retry.',
  ])('requires a real reinstatement from the client (%#)', (tail) => {
    expect(quoteWithdrawalReason(changeOfPlan + '\n' + tail)).toEqual(withdrawn);
  });

  it('keeps speaker boundaries, the latest decision and confirmed staff clarification', () => {
    const turns = 'Speaker 2: Cancel the entire job. Speaker 1: Please prepare the quote.';
    expect(quoteWithdrawalReason(turns)).toEqual(withdrawn);
    expect(quoteWithdrawalReason(turns + ' Speaker 2: Resume the quote.')).toBeNull();
    expect(quoteWithdrawalReason(changeOfPlan, 'Client confirmed they want the quote.')).toBeNull();
    expect(quoteWithdrawalReason(changeOfPlan, 'Ben: The client confirmed they want the quote.')).toBeNull();
    expect(quoteWithdrawalReason(changeOfPlan, 'Resume the quote. No, cancel the whole job.')).toEqual(withdrawn);
  });
});
