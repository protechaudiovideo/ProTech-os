import type { QuestionDelivery } from '@shared/missioncontrol/api';

// A successful webhook response confirms receipt only, never the requested action.
export const answerReceipt: Record<QuestionDelivery, string> = {
  held: 'Saved here · delivery paused',
  acknowledged: 'Delivery accepted · follow-up unconfirmed',
  uncertain: 'Saved here · delivery unconfirmed',
  not_sent: 'Saved here · not sent',
};

export const staleQuestionToast = {
  title: 'This question changed.',
  description: 'Review it again before answering.',
};
