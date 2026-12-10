import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  ReactNode,
} from "react";
import { useQuery } from "@apollo/client";
import { User, Role } from "../types";
import { client, AUTH_EXPIRED_EVENT } from "../apollo-client";
import { LOGOUT } from "../graphql/mutations";
import { CURRENT_USER } from "../graphql/queries";

/** What the session keeps of the account, and refreshes from the server. */
const SESSION_FIELDS = [
  "email",
  "matricule",
  "firstName",
  "lastName",
  "role",
  "profilePicture",
  "requiresPasswordChange",
] as const;

// The Electron desktop app identifies itself through its preload API. It
// falls back to bearer-token auth (stored in localStorage) because the
// httpOnly cookie does not cross its custom-scheme boundary (libroware://).
// The web app (and the installed PWA) uses the httpOnly cookie exclusively.
const isNativeApp =
  typeof window !== "undefined" && !!(window as any).electronAPI;

interface AuthContextType {
  isAuthenticated: boolean;
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  updateUser: (partial: Partial<User>) => void;
  isAdmin: () => boolean;
  isLibrarian: () => boolean;
  isUser: () => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    // Rehydrate session from localStorage.
    // Web: only user JSON is stored (token lives in the httpOnly cookie).
    // Electron: both token and user are stored.
    const storedToken = localStorage.getItem("token");
    const storedUser  = localStorage.getItem("user");

    if (storedUser) {
      try {
        const parsedUser = JSON.parse(storedUser) as User;
        setToken(storedToken || null);
        setUser(parsedUser);
        setIsAuthenticated(true);
      } catch (error) {
        console.error("Error parsing stored user:", error);
        localStorage.removeItem("token");
        localStorage.removeItem("user");
      }
    }
  }, []);

  const login = (newToken: string, newUser: User) => {
    if (isNativeApp && newToken) {
      // Electron: persist bearer token for the Authorization header
      localStorage.setItem("token", newToken);
      setToken(newToken);
    } else {
      // Web: token lives in the httpOnly cookie set by the server; remove any
      // stale bearer token from localStorage to avoid accidental header leaks.
      localStorage.removeItem("token");
      setToken(null);
    }
    localStorage.setItem("user", JSON.stringify(newUser));
    setUser(newUser);
    setIsAuthenticated(true);
  };

  const logout = () => {
    // Clear local state immediately for instant UI response.
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setToken(null);
    setUser(null);
    setIsAuthenticated(false);

    // Clear Apollo cache and ask the server to clear the httpOnly cookie.
    // Both are best-effort — swallowed if network is down.
    client.clearStore().catch(() => {});
    client.mutate({ mutation: LOGOUT }).catch(() => {});
  };

  useEffect(() => {
    // Apollo's error link dispatches this when a request fails because the
    // session is no longer valid (expired/invalid token), so the user is
    // bounced back to the login screen instead of being left on a dead page.
    const handleAuthExpired = () => logout();
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  }, []);

  // The account as the server has it now. Read through the Apollo cache, so a
  // new photo or name shows in the nav as soon as any screen saves it, and
  // refetched by the live updates when staff or another device change it.
  const { data: current } = useQuery<{ user: User | null }>(CURRENT_USER, {
    variables: { id: user?.id },
    skip: !user?.id,
    fetchPolicy: "cache-and-network",
  });
  const latest = current?.user;
  useEffect(() => {
    if (!latest) return;
    setUser((prev) => {
      if (!prev || prev.id !== latest.id) return prev;
      if (SESSION_FIELDS.every((key) => prev[key] === latest[key])) return prev;
      const updated = { ...prev };
      for (const key of SESSION_FIELDS) (updated as Record<string, unknown>)[key] = latest[key];
      localStorage.setItem("user", JSON.stringify(updated));
      return updated;
    });
  }, [latest]);

  const updateUser = (partial: Partial<User>) => {
    setUser(prev => {
      if (!prev) return prev;
      const updated = { ...prev, ...partial };
      localStorage.setItem("user", JSON.stringify(updated));
      return updated;
    });
  };

  const isAdmin = () => user?.role?.toUpperCase() === "ADMIN";

  const isLibrarian = () => {
    const role = user?.role?.toUpperCase();
    return role === "LIBRARIAN" || role === "ADMIN";
  };

  const isUser = () => user?.role?.toUpperCase() === "USER";

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
        token,
        login,
        logout,
        updateUser,
        isAdmin,
        isLibrarian,
        isUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

export default AuthContext;
