/** A selectable project line. Cable quantities are per unit, never the number of available ports. */
export type Device = {
  id: string;
  name: string;
  room: string;
  floor: string;
  qty: number;
  suggestions: { id: string; qty: number }[];
  reason: string;
};
