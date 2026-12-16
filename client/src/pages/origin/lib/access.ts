// What the signed-in person may do in Origin (D-14): ProTech OS roles replace the app's own roles
// and permission switches. view = calculator and own projects read-only, edit = save and share
// (the app's normal user), manage = Database page and Analytics (the app's Admin / Super Admin).
import { atLeast } from "@shared/modules";
import { useAuth } from "@/hooks/use-auth";

export function useOriginAccess() {
  const { user } = useAuth();
  const level = user?.access.origin ?? "none";
  return { level, canEdit: atLeast(level, "edit"), canManage: atLeast(level, "manage") };
}
