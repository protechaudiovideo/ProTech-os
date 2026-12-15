import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { Loader2 } from "lucide-react";
import type { User } from "@shared/schema/inventory";

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  profileError: { status: number } | null;
  isTransitioning: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profileError, setProfileError] = useState<{ status: number } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isTransitioning, setIsTransitioning] = useState(false);

  const refreshUser = useCallback(async () => {
    setProfileError(null);
    setIsLoading(true);
    try {
      const res = await inventoryFetch("/api/auth/me", { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
      } else {
        setProfileError({ status: res.status });
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const login = async (email: string, password: string) => {
    const res = await inventoryFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ email, password }),
    });

    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || "Login failed");
    }

    const data = await res.json();
    setIsTransitioning(true);
    await new Promise(resolve => setTimeout(resolve, 1000));
    setUser(data.user);
    setIsTransitioning(false);
  };

  const signup = async (name: string, email: string, password: string) => {
    const res = await inventoryFetch("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ name, email, password, confirmPassword: password }),
    });

    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || "Signup failed");
    }

    const data = await res.json();
    setUser(data.user);
  };

  // ProTech OS: signing out is ProTech OS's (D-07).
  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
    setUser(null);
    window.location.assign("/login");
  };

  if (isTransitioning) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center bg-background">
        <Loader2 className="w-12 h-12 animate-spin text-primary" />
        <p className="mt-4 text-muted-foreground">Loading...</p>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={{ user, isLoading, profileError, isTransitioning, login, signup, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
