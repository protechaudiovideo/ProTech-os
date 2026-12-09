import { Link } from "wouter";
import { FolderKanban, Users, LogOut, Settings, ClipboardList, ClipboardCheck, Receipt, FileBarChart } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/pages/timeclock-app/components/ui/dropdown-menu";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { queryClient } from "@/pages/timeclock-app/lib/queryClient";
import type { User } from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";

interface UserMenuProps {
  user: User;
}

export function UserMenu({ user }: UserMenuProps) {
  const isAdmin = user.role === "admin";
  const canViewReports = canAdjustTimes(user.role ?? undefined);
  const roleLabel = user.role === "project_manager" ? "Project Manager" : user.role;

  // ProTech OS: Sign Out signs out of ProTech OS (D-07).
  const logoutMutation = useMutation({
    mutationFn: () => fetch("/api/auth/logout", { method: "POST", credentials: "include" }),
    onSuccess: () => {
      queryClient.clear();
      window.location.assign("/login");
    },
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="flex items-center gap-2 h-auto py-1.5 px-2" data-testid="button-user-menu">
          <div className="hidden sm:block text-right">
            <div className="text-sm font-medium leading-tight">
              {user.displayName || user.username || "Team member"}
            </div>
            <div className="text-xs text-muted-foreground capitalize">
               {roleLabel}
            </div>
          </div>
          <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center text-sm font-medium">
            {(user.displayName || user.username || "Team member").charAt(0).toUpperCase()}
          </div>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium">{user.displayName || user.username || "Team member"}</p>
             <p className="text-xs text-muted-foreground capitalize">{roleLabel}</p>
          </div>
        </DropdownMenuLabel>
        {isAdmin && (
          <>
            <DropdownMenuSeparator />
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
            <DropdownMenuSeparator />
            <Link href="/admin/reports">
              <DropdownMenuItem className="cursor-pointer" data-testid="menu-item-project-manager-reports">
                <FileBarChart className="mr-2 h-4 w-4" />
                Reports
              </DropdownMenuItem>
            </Link>
          </>
        )}
        <DropdownMenuSeparator />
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
        <DropdownMenuItem 
          className="cursor-pointer text-destructive focus:text-destructive" 
          onClick={() => logoutMutation.mutate()}
          data-testid="menu-item-logout"
        >
          <LogOut className="mr-2 h-4 w-4" />
          Sign Out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
