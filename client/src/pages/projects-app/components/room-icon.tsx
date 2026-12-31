import {
  ArrowDownToLine, ArrowUpDown, ArrowUpFromLine, Baby, Bath, BedDouble, Building2, CarFront,
  Clapperboard, CookingPot, DoorClosed, DoorOpen, Dumbbell, Fence, Gamepad2, Hammer, House,
  LampDesk, Library, MapPin, Martini, Refrigerator, Server, Shirt, Sofa, Sun, Trees, Umbrella,
  Utensils, WashingMachine, Waves, Wine, Wrench, type LucideIcon,
} from 'lucide-react';

// Match specific spaces before their qualifiers (e.g. "Garage Rack", "Bedroom Closet").
const rooms: [RegExp, LucideIcon][] = [
  [/\b(rack|network|server|equipment|data room|av closet|it closet|mdf|idf)\b/, Server],
  [/\b(bath(room)?s?|powder room|washroom|restroom|shower|ensuite|wc)\b/, Bath],
  [/\b(laundry|washer)\b/, WashingMachine],
  [/\b(utility|mechanical|electrical|boiler|furnace)\b/, Wrench],
  [/\b(closet|wardrobe|dressing room)\b/, Shirt],
  [/\b(gym|fitness|workout|exercise|yoga)\b/, Dumbbell],
  [/\b(theat(er|re)|cinema|media room|screening room)\b/, Clapperboard],
  [/\b(games?|gaming|playroom|play room|rec(reation)? room|billiards)\b/, Gamepad2],
  [/\b(wine|cellar)\b/, Wine],
  [/\bbar\b/, Martini],
  [/\bpantry\b/, Refrigerator],
  [/\bkitchen(ette)?\b/, CookingPot],
  [/\b(dining|breakfast)\b/, Utensils],
  [/\b(living|family|great|sitting|keeping) (room|rm)\b|\b(den|lounge|loft)\b/, Sofa],
  [/\b(nursery|kids? room)\b/, Baby],
  [/\b(bed(room)?s?|guest room|bunk room|primary suite|master suite|br|bdrm)\b/, BedDouble],
  [/\b(office|study)\b/, LampDesk],
  [/\blibrary\b/, Library],
  [/\b(workshop|shop|shed)\b/, Hammer],
  [/\b(garage|carport|driveway)\b/, CarFront],
  [/\b(foyer|entry(way)?|entrance|mud ?room|vestibule)\b/, DoorOpen],
  [/\b(door|hall(way)?|corridor)\b/, DoorClosed],
  [/\b(stairs?|staircase|stairwell|landing|elevator)\b/, ArrowUpDown],
  [/\b(pool|spa|hot tub)\b/, Waves],
  [/\b(patio|deck|porch|terrace|balcony|lanai|cabana)\b/, Umbrella],
  [/\b(sunroom|sun room|solarium)\b/, Sun],
  [/\b(gate|fence)\b/, Fence],
  [/\b((back|front|side)?yard|outside|outdoor|exterior|garden|landscape)\b/, Trees],
  [/\b(basement|lower level)\b/, ArrowDownToLine],
  [/\b(attic|roof)\b/, ArrowUpFromLine],
  [/\b(floor|level|upstairs|downstairs)\b/, Building2],
  [/^(whole (house|home)|house|home|general)$/, House],
];

export function RoomIcon({ room, className }: { room: string; className: string }) {
  // Use the same leaf shown in the room picker. Keep the full path for filtering.
  const label = room.split(/[>›]/).at(-1) ?? room;
  const name = label.toLowerCase().replace(/['’]/g, '').replace(/[^a-z]+/g, ' ').trim();
  const Icon = rooms.find(([pattern]) => pattern.test(name))?.[1] ?? MapPin;
  return <Icon aria-hidden="true" className={className} />;
}
