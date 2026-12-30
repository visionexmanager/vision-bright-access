import { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useAdmin } from "@/hooks/useAdmin";
import { useOwnerAppManifest } from "@/hooks/useOwnerAppManifest";

export function AdminRoute({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: adminLoading } = useAdmin();
  const { pathname } = useLocation();
  useOwnerAppManifest(isAdmin);

  if (authLoading || adminLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!user) return <Navigate to={`/login?returnTo=${encodeURIComponent(pathname)}`} replace />;
  if (!isAdmin) return <Navigate to="/" replace />;

  return <>{children}</>;
}
