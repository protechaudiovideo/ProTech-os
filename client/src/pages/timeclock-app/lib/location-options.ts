// The six location types with their label, icon and description, in one place (audit A-TCK-27: the app
// repeated this list in five components). Each screen keeps its own order, exactly as the app showed it.
import { Building2, Car, HardHat, Laptop, Users, Wrench } from "lucide-react";
import type { LocationType } from "@shared/schema/timeclock";

export interface LocationOption {
  type: LocationType;
  label: string;
  icon: typeof Building2;
  description: string;
}

const OPTIONS: Record<LocationType, LocationOption> = {
  drive: { type: "drive", label: "Drive Time", icon: Car, description: "Driving to or between job sites" },
  warehouse: { type: "warehouse", label: "Warehouse", icon: Building2, description: "Working at the main warehouse" },
  "on-site": { type: "on-site", label: "On-Site", icon: HardHat, description: "Working at a project location" },
  "service-call": { type: "service-call", label: "Service Call", icon: Wrench, description: "On a service or repair call" },
  remote: { type: "remote", label: "Remote", icon: Laptop, description: "Working from home or remotely" },
  consultation: { type: "consultation", label: "Consultation", icon: Users, description: "Meeting with a client to consult" },
};

export const locationLabel = (type: LocationType) => OPTIONS[type].label;

/** The options in the given order. */
export function locationOptionsIn(order: readonly LocationType[]): LocationOption[] {
  return order.map((type) => OPTIONS[type]);
}

/** Clock-in card order. */
export const CLOCK_IN_ORDER = ["drive", "warehouse", "on-site", "service-call", "remote", "consultation"] as const;
/** Time Change (late clock-in) dialog order. */
export const LATE_CLOCK_IN_ORDER = ["warehouse", "on-site", "remote", "service-call", "consultation", "drive"] as const;
/** Manual entry / Record a Day order. */
export const MANUAL_ENTRY_ORDER = ["warehouse", "remote", "on-site", "service-call", "consultation", "drive"] as const;
