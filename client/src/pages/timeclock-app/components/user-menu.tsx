import { Link } from "wouter";
import { FolderKanban, Users, Settings, ClipboardList, ClipboardCheck, Receipt, FileBarChart, MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/pages/timeclock-app/components/ui/dropdown-menu";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import type { User } from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";

interface UserMenuProps {
  user: User;
}

export function UserMenu({ user }: UserMenuProps) {
  const isAdmin = user.role === "admin";
  const canViewReports = canAdjustTimes(user.role ?? undefined);

  // ProTech OS (D-41): the shell shows who is signed in and owns sign-out, so this is the module's menu only:
  // a neutral icon button instead of the avatar and name, and no name block or Sign Out item.

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Timeclock menu" title="Timeclock menu" data-testid="button-user-menu">
          <MoreHorizontal className="h-5 w-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {isAdmin && (
          <>
            <Link href="/admin/projects">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-admin-projects">
                <FolderKanban className="mr-2 h-4 w-4" />
                Projects
              </DropdownMenuItem>
            </Link>
            <Link href="/admin/users">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-admin-users">
                <Users className="mr-2 h-4 w-4" />
                Users
              </DropdownMenuItem>
            </Link>
            <Link href="/admin/paychecks">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-admin-paychecks">
                <Receipt className="mr-2 h-4 w-4" />
                Paychecks
              </DropdownMenuItem>
            </Link>
            <Link href="/admin/requests">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-admin-requests">
                <ClipboardList className="mr-2 h-4 w-4" />
                Requests
              </DropdownMenuItem>
            </Link>
          </>
        )}
        {!isAdmin && canViewReports && (
          <>
            <Link href="/admin/reports">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-project-manager-reports">
                <FileBarChart className="mr-2 h-4 w-4" />
                Reports
              </DropdownMenuItem>
            </Link>
          </>
        )}
        {(isAdmin || canViewReports) && <DropdownMenuSeparator />}
        {!isAdmin && (
          <Link href="/my-requests">
            <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-my-requests">
              <ClipboardCheck className="mr-2 h-4 w-4" />
              My Requests
            </DropdownMenuItem>
          </Link>
        )}
        <Link href="/settings">
          <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-settings">
            <Settings className="mr-2 h-4 w-4" />
            Settings
          </DropdownMenuItem>
        </Link>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
