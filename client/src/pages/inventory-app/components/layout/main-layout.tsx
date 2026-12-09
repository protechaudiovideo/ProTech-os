import { ReactNode, useState, useEffect, useMemo, useRef, memo } from "react";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useLock, useLockTimer } from "@/pages/inventory-app/lib/edit-mode";
import { useTheme } from "@/pages/inventory-app/lib/theme";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useEditModal, useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Input } from "@/pages/inventory-app/components/ui/input";
import type { Location, Item } from "@shared/schema/inventory";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/pages/inventory-app/components/ui/dropdown-menu";
import {
  Package,
  Search,
  FileText,
  Settings,
  User,
  LogOut,
  Pencil,
  PencilOff,
  Moon,
  Sun,
  ChevronRight,
  Menu,
  TrendingDown,
  Plus,
  Mic,
  FolderInput,
  Trash2,
} from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { AddLocationModal } from "@/pages/inventory-app/components/inventory/add-location-modal";
import { VoiceInventory } from "@/pages/inventory-app/components/voice-inventory";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { DeleteItemsDialog } from "@/pages/inventory-app/components/inventory/delete-items-dialog";
import { AddItemModal } from "@/pages/inventory-app/components/inventory/add-item-modal";

interface MainLayoutProps {
  children: ReactNode;
}

// Isolated timer display component - only this re-renders every second
const TimerDisplay = memo(function TimerDisplay() {
  const { timeRemaining } = useLockTimer();
  return <>{timeRemaining}s</>;
});

const sidebarNavItems = [
  { href: "/inventory", icon: Package, label: "Inventory" },
  { href: "/", icon: Search, label: "Search" },
  { href: "/low-stock", icon: TrendingDown, label: "Low Stock" },
  { href: "/logs", icon: FileText, label: "Logs" },
  { href: "/settings", icon: Settings, label: "Settings" },
];

export function MainLayout({ children }: MainLayoutProps) {
  const { user, logout } = useAuth();
  const { isLocked, toggleLock } = useLock();
  const { theme, toggleTheme } = useTheme();
  const { selectedIds, clearSelection, selectedCount } = useSelection();
  const { handler: addActionHandler } = useAddAction();
  const { isAddItemOpen, closeAddItem } = useAddItem();
  const { isEditModalOpen } = useEditModal();
  const setEditModalOpen = useEditModalReporter();
  const [location, navigate] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [addLocationOpen, setAddLocationOpen] = useState(false);
  const [moveItemsOpen, setMoveItemsOpen] = useState(false);
  const [deleteItemsOpen, setDeleteItemsOpen] = useState(false);
  const [capturedMoveIds, setCapturedMoveIds] = useState<string[]>([]);
  const [capturedDeleteIds, setCapturedDeleteIds] = useState<string[]>([]);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState(false);
  const [mobileSearchQuery, setMobileSearchQuery] = useState(
    () => sessionStorage.getItem("search:query") || ""
  );
  const [mobileKeyboardInset, setMobileKeyboardInset] = useState(0);
  
  // Keep a ref to always have the latest selectedIds (avoids stale closure issues)
  const selectedIdsRef = useRef<Set<string>>(selectedIds);
  selectedIdsRef.current = selectedIds;

  const { data: locations } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const handleMobileSearchChange = (value: string) => {
    setMobileSearchQuery(value);
    sessionStorage.setItem("search:query", value);

    if (location !== "/") {
      navigate("/");
      return;
    }

    window.dispatchEvent(
      new CustomEvent("inventory-search-query", { detail: value })
    );
  };

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const updateKeyboardInset = () => {
      const inset = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop
      );

      // Small viewport differences come from browser chrome, not the keyboard.
      setMobileKeyboardInset(inset > 120 ? inset : 0);
    };

    updateKeyboardInset();
    viewport.addEventListener("resize", updateKeyboardInset);
    viewport.addEventListener("scroll", updateKeyboardInset);
    window.addEventListener("orientationchange", updateKeyboardInset);

    return () => {
      viewport.removeEventListener("resize", updateKeyboardInset);
      viewport.removeEventListener("scroll", updateKeyboardInset);
      window.removeEventListener("orientationchange", updateKeyboardInset);
    };
  }, []);
  
  const handleOpenMoveModal = () => {
    const currentIds = selectedIdsRef.current;
    const idsToMove = Array.from(currentIds);
    setCapturedMoveIds(idsToMove);
    setMoveItemsOpen(true);
    setEditModalOpen(true);
  };
  
  const handleMoveSuccess = () => {
    clearSelection();
    setCapturedMoveIds([]);
    setMoveItemsOpen(false);
    setEditModalOpen(false);
  };
  
  const handleOpenDeleteDialog = () => {
    // Use ref to always get the latest selectedIds (avoids stale closure)
    const currentIds = selectedIdsRef.current;
    setCapturedDeleteIds(Array.from(currentIds));
    setDeleteItemsOpen(true);
  };
  
  const handleDeleteSuccess = () => {
    clearSelection();
    setCapturedDeleteIds([]);
    setDeleteItemsOpen(false);
  };

  const rootPages = ["/", "/inventory", "/low-stock", "/logs", "/settings"];
  const isAtRoot = rootPages.includes(location);


  useSwipeBack({
    onSwipeAtRoot: () => setSidebarOpen(true),
    isAtRoot,
    edgeWidth: 50,
    minSwipeDistance: 60,
  });

  const isViewer = user?.role === "viewer";

  return (
    <div className="min-h-screen bg-background flex flex-col lg:flex-row">
      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-50 bg-background border-b px-4 h-14 flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          data-testid="button-mobile-menu"
        >
          <Menu className="w-5 h-5" />
        </Button>

        <Link
          href="/"
          className="flex flex-1 items-center gap-2"
          data-testid="link-search-home-mobile"
        >
          <Search className="w-5 h-5 text-primary" />
          <h1 className="font-semibold text-base truncate">Inventory Pro</h1>
        </Link>

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            data-testid="button-theme-toggle-mobile"
          >
            {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" data-testid="button-user-menu-mobile">
                <User className="w-5 h-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <div className="px-2 py-1.5">
                <p className="text-sm font-medium">{user?.name}</p>
                <p className="text-xs text-muted-foreground">{user?.email}</p>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => logout()} data-testid="button-logout-mobile">
                <LogOut className="w-4 h-4 mr-2" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 bg-black/50"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed lg:sticky top-0 left-0 z-50 lg:z-0 h-screen w-64 bg-sidebar border-r flex flex-col transition-transform lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <Link
          href="/"
          onClick={() => setSidebarOpen(false)}
          className="p-4 border-b flex items-center gap-3"
          data-testid="link-search-home-sidebar"
        >
          <div className="w-10 h-10 rounded-md bg-white dark:bg-white flex items-center justify-center border">
            <Search className="w-5 h-5 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="font-semibold text-sm truncate">Inventory Pro</h1>
            <p className="text-xs text-muted-foreground truncate">Inventory Manager</p>
          </div>
        </Link>

        <nav className="flex-1 overflow-y-auto p-4 space-y-6">
          <div className="space-y-1">
            {sidebarNavItems.map((item) => {
              const isActive = item.href === "/inventory" 
                ? (location === "/inventory" || location.startsWith("/location"))
                : location === item.href;
              return (
                <Link key={item.href} href={item.href}>
                  <span
                    className={cn(
                      "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium cursor-pointer transition-colors",
                      isActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                        : "text-sidebar-foreground hover-elevate"
                    )}
                    onClick={() => setSidebarOpen(false)}
                    data-testid={`nav-${item.label.toLowerCase()}`}
                  >
                    <item.icon className="w-4 h-4" />
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between px-3">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                Locations
              </p>
              {!isViewer && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="w-6 h-6"
                  onClick={() => setAddLocationOpen(true)}
                  data-testid="button-add-location-sidebar"
                >
                  <Plus className="w-4 h-4" />
                </Button>
              )}
            </div>
            <div className="space-y-1">
              {locations?.map((loc) => {
                const href = `/location/${loc.slug || loc.id}`;
                const isActive = location.startsWith(href) || location.startsWith(`/location/${loc.id}`);
                const LocationIcon = getFolderIcon(loc.type);
                return (
                  <Link key={loc.id} href={href}>
                    <span
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium cursor-pointer transition-colors",
                        isActive
                          ? "bg-sidebar-accent text-sidebar-accent-foreground"
                          : "text-sidebar-foreground hover-elevate"
                      )}
                      onClick={() => setSidebarOpen(false)}
                      data-testid={`nav-location-${loc.id}`}
                    >
                      <LocationIcon className="w-4 h-4" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                      <span className="flex-1 truncate">{loc.name}</span>
                      <ChevronRight className="w-4 h-4 opacity-50" />
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        </nav>

        {/* User Profile */}
        <div className="p-4 border-t bg-sidebar">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center">
              <User className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{user?.name}</p>
              <Badge variant="secondary" className="text-xs capitalize">
                {user?.role}
              </Badge>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              className="hidden lg:flex"
              data-testid="button-theme-toggle"
            >
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => logout()}
              className="hidden lg:flex"
              data-testid="button-logout"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-screen lg:min-h-0 overflow-x-hidden">
        {children}
      </main>

      {/* Desktop Floating Nav Bar - mirrors mobile bottom nav */}
      <div className="hidden lg:flex fixed bottom-6 right-6 z-40 items-center gap-3">
        <AnimatePresence mode="wait" initial={false}>
          {!isLocked && (
            <motion.div
              key="desktop-action-bar"
              initial={{ opacity: 0, x: 20, scale: 0.9 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 20, scale: 0.9 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="flex items-center gap-2 bg-background/80 backdrop-blur-xl border rounded-full px-2 py-1.5 shadow-lg"
              data-testid="desktop-action-bar"
            >
              <button
                onClick={handleOpenMoveModal}
                disabled={selectedCount === 0}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                  selectedCount === 0
                    ? "text-muted-foreground/50 cursor-not-allowed"
                    : "bg-primary/10 border border-primary/20 text-primary hover:bg-primary/20"
                )}
                data-testid="desktop-nav-move"
              >
                <FolderInput className="w-4 h-4" />
                <span className="font-medium">Move ({selectedCount})</span>
              </button>
              <button
                onClick={handleOpenDeleteDialog}
                disabled={selectedCount === 0}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                  selectedCount === 0
                    ? "text-muted-foreground/50 cursor-not-allowed"
                    : "bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                )}
                data-testid="desktop-nav-delete"
              >
                <Trash2 className="w-4 h-4" />
                <span className="font-medium">Delete ({selectedCount})</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {!isViewer && (
          <div className="relative">
            <AnimatePresence>
              {!isLocked && (
                <motion.button
                  initial={{ opacity: 0, y: 0, scale: 0.5 }}
                  animate={{ opacity: 1, y: -60, scale: 1 }}
                  exit={{ opacity: 0, y: 0, scale: 0.5 }}
                  transition={{ duration: 0.25, ease: [0.34, 1.56, 0.64, 1] }}
                  style={{ willChange: "transform, opacity" }}
                  onClick={() => {
                    if (addActionHandler?.onAdd) {
                      addActionHandler.onAdd();
                    } else if (location === "/inventory") {
                      setAddLocationOpen(true);
                    }
                  }}
                  className="absolute top-0 left-1/2 -translate-x-1/2 w-12 h-12 rounded-full bg-primary shadow-lg flex items-center justify-center"
                  data-testid="button-add-new-desktop"
                >
                  <Plus className="w-5 h-5 text-primary-foreground" />
                </motion.button>
              )}
            </AnimatePresence>

            <button
              onClick={toggleLock}
              className={cn(
                "w-14 h-14 rounded-full flex items-center justify-center cursor-pointer relative transition-all duration-200 ease-out shadow-lg",
                isLocked
                  ? "bg-muted text-muted-foreground"
                  : "bg-sky-500 text-white shadow-[0_8px_20px_-4px_rgba(14,165,233,0.5)]"
              )}
              data-testid="button-edit-mode-toggle-desktop"
            >
              {isLocked ? (
                <Pencil className="w-6 h-6" />
              ) : (
                <div className="relative">
                  <PencilOff className="w-6 h-6" />
                  <span className="absolute -top-6 left-1/2 -translate-x-1/2 text-xs font-bold tabular-nums bg-background text-foreground px-1.5 py-0.5 rounded-full shadow">
                    <TimerDisplay />
                  </span>
                </div>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Mobile Floating Bottom Nav */}
      <AnimatePresence>
        {!sidebarOpen && !voiceSheetOpen && !isEditModalOpen && (
          <motion.nav
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="lg:hidden fixed left-4 right-4 z-[60] flex items-center justify-center gap-3"
            style={{
              bottom: mobileKeyboardInset > 0 ? mobileKeyboardInset + 12 : 36,
              transition: "bottom 160ms ease-out",
            }}
          >
            {/* Mic Button - Left Side */}
            <button
              onClick={() => setVoiceSheetOpen(true)}
              className="w-12 h-12 rounded-full glass flex items-center justify-center shrink-0"
              data-testid="button-voice-bottom-nav"
            >
              <Mic className="w-5 h-5 text-muted-foreground" />
            </button>

            {/* Center search shortcut */}
            <div 
              className="glass rounded-full h-12 flex-1 max-w-[240px] flex items-center p-1 relative overflow-hidden"
              style={{ willChange: "transform" }}
            >
              {isLocked ? (
                <div className="relative h-full w-full">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    value={mobileSearchQuery}
                    onFocus={() => {
                      if (location !== "/") navigate("/");
                    }}
                    onChange={(event) => handleMobileSearchChange(event.target.value)}
                    placeholder="Search inventory..."
                    className="h-full border-0 bg-transparent py-0 pl-9 pr-3 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                    data-testid="input-mobile-search"
                  />
                </div>
              ) : (
                  /* Action buttons - shown when unlocked */
                  <motion.div
                    key="action-bar"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.1, ease: "easeOut" }}
                    className="flex items-center w-full gap-1"
                    style={{ willChange: "opacity" }}
                  >
                    <button
                      onClick={handleOpenMoveModal}
                      disabled={selectedCount === 0}
                      className={cn(
                        "flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                        selectedCount === 0 
                          ? "text-muted-foreground/50 cursor-not-allowed" 
                          : "bg-black/10 dark:bg-white/10 border border-black/10 dark:border-white/10 text-foreground hover:bg-black/15 dark:hover:bg-white/15"
                      )}
                      data-testid="mobile-nav-move"
                    >
                      <span className="font-medium">Move ({selectedCount})</span>
                    </button>
                    <button
                      onClick={handleOpenDeleteDialog}
                      disabled={selectedCount === 0}
                      className={cn(
                        "flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                        selectedCount === 0 
                          ? "text-muted-foreground/50 cursor-not-allowed" 
                          : "bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                      )}
                      data-testid="mobile-nav-delete"
                    >
                      <span className="font-medium">Delete ({selectedCount})</span>
                    </button>
                  </motion.div>
              )}
            </div>
        
        {/* Edit Button Container - Right Side */}
        {!isViewer && (
          <div className="relative shrink-0">
            {/* Add New Button - slides up from edit button when unlocked */}
            <AnimatePresence>
              {!isLocked && (
                <motion.button
                  initial={{ opacity: 0, y: 0, scale: 0.5 }}
                  animate={{ opacity: 1, y: -56, scale: 1 }}
                  exit={{ opacity: 0, y: 0, scale: 0.5 }}
                  transition={{ duration: 0.25, ease: [0.34, 1.56, 0.64, 1] }}
                  style={{ willChange: "transform, opacity" }}
                  onClick={() => {
                    if (addActionHandler?.onAdd) {
                      addActionHandler.onAdd();
                    } else if (location === "/inventory") {
                      setAddLocationOpen(true);
                    }
                  }}
                  className="absolute top-0 left-0 w-12 h-12 rounded-full bg-primary shadow-lg flex items-center justify-center"
                  data-testid="button-add-new"
                >
                  <Plus className="w-5 h-5 text-primary-foreground" />
                </motion.button>
              )}
            </AnimatePresence>
            
            {/* Edit Button - glass when locked, sky blue when unlocked */}
            <button
              onClick={toggleLock}
              className={cn(
                "w-12 h-12 rounded-full flex items-center justify-center cursor-pointer relative transition-all duration-200 ease-out",
                isLocked 
                  ? "glass text-muted-foreground" 
                  : "bg-sky-500 text-white shadow-[0_8px_20px_-4px_rgba(14,165,233,0.5)] backdrop-blur-xl backdrop-saturate-[1.8] border border-white/20"
              )}
              data-testid="button-edit-mode-toggle"
            >
              {isLocked ? (
                <Pencil className="w-5 h-5" />
              ) : (
                <PencilOff className="w-5 h-5" />
              )}
            </button>
          </div>
        )}
          </motion.nav>
        )}
      </AnimatePresence>
      
      {/* Controlled VoiceInventory for bottom nav mic button */}
      <VoiceInventory open={voiceSheetOpen} onOpenChange={setVoiceSheetOpen} />
      <AddItemModal open={isAddItemOpen} onOpenChange={(open) => !open && closeAddItem()} />

      <AddLocationModal open={addLocationOpen} onOpenChange={setAddLocationOpen} />
      
      <MoveItemsModal
        open={moveItemsOpen}
        onOpenChange={(open) => {
          setMoveItemsOpen(open);
          setEditModalOpen(open);
        }}
        itemIds={capturedMoveIds}
        currentFolderId=""
        onSuccess={handleMoveSuccess}
      />
      
      <DeleteItemsDialog
        open={deleteItemsOpen}
        onOpenChange={setDeleteItemsOpen}
        itemIds={capturedDeleteIds}
        onSuccess={handleDeleteSuccess}
      />
    </div>
  );
}
