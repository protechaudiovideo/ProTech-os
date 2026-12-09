// What the signed-in person may do in Auto SMS (ProTech OS roles; the server checks the same levels).
// view: look only; edit: events, Send Now, Skip, Refresh, templates, adding an opt-out; manage: settings, rules,
// removing an opt-out, the test text.
import { atLeast } from "@shared/modules";
import { useAuth } from "@/hooks/use-auth";

export function useSmsAccess() {
  const { user } = useAuth();
  const level = user?.access.autosms ?? "none";
  return { canEdit: atLeast(level, "edit"), canManage: atLeast(level, "manage") };
}
