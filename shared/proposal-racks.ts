// A planning allowance only. Neither the quote nor a saved rack is modified.
export type ProposalRack = {
  room: string;
  size: string;
  spare: string;
  vents: { one: number; two: number };
  included: number;
  parts: string[];
  review: string[];
};
