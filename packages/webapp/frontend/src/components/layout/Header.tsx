import { useState } from "react";
import { Link, useLocation } from "react-router";
import { Upload, Download, Loader2, Check, AlertCircle, Users, Map, Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { useSyncPush, useSyncPull, useSyncStatus } from "@/hooks/use-sync";
import { useMediaQuery } from "@/hooks/use-media-query";

type SyncStatus = "idle" | "loading" | "success" | "error";

function observedTime(value?: string): string {
  if (!value) return "never observed";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "time unavailable" : date.toLocaleString();
}

function operationLabel(name: "Pull" | "Push", status?: { lastAttempt?: { outcome: string; recordedAt: string }; lastSuccess?: { recordedAt: string } }): string {
  if (!status?.lastAttempt) return `${name}: never observed`;
  const { outcome, recordedAt } = status.lastAttempt;
  if (outcome === "failure") return `${name} failed: ${observedTime(recordedAt)}`;
  if (outcome === "local-only") return `${name}: local-only evidence at ${observedTime(recordedAt)}`;
  if (outcome === "no-op") return `${name}: no-op at ${observedTime(recordedAt)}`;
  return `${name} succeeded: ${observedTime(status.lastSuccess?.recordedAt ?? recordedAt)}`;
}

export function Header() {
  const location = useLocation();
  const pushMutation = useSyncPush();
  const pullMutation = useSyncPull();
  const syncStatus = useSyncStatus();
  const isMobile = useMediaQuery("(max-width: 768px)");

  const [pushStatus, setPushStatus] = useState<SyncStatus>("idle");
  const [pullStatus, setPullStatus] = useState<SyncStatus>("idle");
  const [actionError, setActionError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  function handlePush() {
    setActionError(null);
    setPushStatus("loading");
    pushMutation.mutate(undefined, {
      onSuccess: () => setPushStatus("success"),
      onError: (error) => {
        setPushStatus("error");
        setActionError(`Push failed: ${error.message}`);
      },
    });
  }

  function handlePull() {
    setActionError(null);
    setPullStatus("loading");
    pullMutation.mutate(undefined, {
      onSuccess: () => setPullStatus("success"),
      onError: (error) => {
        setPullStatus("error");
        setActionError(`Pull failed: ${error.message}`);
      },
    });
  }

  const navigationItems = [
    { path: "/", label: "Dashboard", icon: null },
    { path: "/issues", label: "Issues", icon: null },
    { path: "/users", label: "Users", icon: Users },
    { path: "/roadmaps", label: "Roadmaps", icon: Map },
  ];
  const isActive = (path: string) => location.pathname === path;
  const status = syncStatus.data;
  const remoteLabel = status?.remote === "configured"
    ? "Remote configured"
    : status?.remote === "not-configured" ? "No remote configured" : "Remote unknown";
  const pendingLocalEvidence = status?.push.lastAttempt?.outcome === "local-only";

  return (
    <header className="border-b bg-white">
      <div className="px-6 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link to="/" className="text-xl font-semibold tracking-tight text-slate-900 hover:text-slate-700 transition-normal focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring outline-none">
              agentrack
            </Link>
          </div>

          {/* Desktop Navigation */}
          <nav aria-label="Main navigation" className="hidden md:flex items-center gap-2">
            {navigationItems.map((item) => (
              <Link key={item.path} to={item.path} aria-current={isActive(item.path) ? "page" : undefined}>
                <Button variant={isActive(item.path) ? "secondary" : "ghost"} size="sm" className="gap-1.5 hover:bg-slate-50 transition-colors transition-normal focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring outline-none">
                  {item.icon && <item.icon className="h-3.5 w-3.5" />}
                  {item.label}
                </Button>
              </Link>
            ))}
          </nav>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handlePush} disabled={pushStatus === "loading" || pullStatus === "loading"} className="gap-1.5 hover:bg-slate-50 transition-colors transition-normal focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring outline-none">
              {pushStatus === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : pushStatus === "success" ? <Check className="h-3.5 w-3.5 text-green-600" /> : pushStatus === "error" ? <AlertCircle className="h-3.5 w-3.5 text-red-500" /> : <Upload className="h-3.5 w-3.5" />}
              Push
            </Button>
            <Button variant="outline" size="sm" onClick={handlePull} disabled={pushStatus === "loading" || pullStatus === "loading"} className="gap-1.5 hover:bg-slate-50 transition-colors">
              {pullStatus === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : pullStatus === "success" ? <Check className="h-3.5 w-3.5 text-green-600" /> : pullStatus === "error" ? <AlertCircle className="h-3.5 w-3.5 text-red-500" /> : <Download className="h-3.5 w-3.5" />}
              Pull
            </Button>
            <div className="w-full text-right text-[11px] leading-4 text-muted-foreground" aria-live="polite">
              <div>{remoteLabel} · Freshness unknown</div>
              {status && <div>{operationLabel("Pull", status.pull)} · {operationLabel("Push", status.push)}</div>}
              {pendingLocalEvidence && <div className="text-amber-700">Local-only work observed; publication is not confirmed</div>}
              {syncStatus.isError && <div className="text-red-600">Sync status unavailable: {syncStatus.error.message}</div>}
              {actionError && <div className="text-red-600">{actionError}</div>}
            </div>
          </div>

          {isMobile && (
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger render={<Button variant="ghost" size="sm" aria-label="Open navigation menu" className="md:hidden hover:bg-slate-50 transition-colors transition-normal focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring outline-none" />}>
                <Menu className="h-5 w-5" />
              </SheetTrigger>
              <SheetContent side="right" className="w-80">
                <div className="flex flex-col gap-4 p-6">
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-semibold">Navigation</h2>
                    <Button variant="ghost" size="sm" onClick={() => setMobileMenuOpen(false)}><X className="h-5 w-5" /></Button>
                  </div>
                  <nav aria-label="Mobile navigation" className="flex flex-col gap-4">
                    {navigationItems.map((item) => (
                      <Link key={item.path} to={item.path} aria-current={isActive(item.path) ? "page" : undefined} onClick={() => setMobileMenuOpen(false)}>
                        <Button variant={isActive(item.path) ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                          {item.icon && <item.icon className="h-4 w-4" />}
                          {item.label}
                        </Button>
                      </Link>
                    ))}
                  </nav>
                </div>
              </SheetContent>
            </Sheet>
          )}
        </div>
      </div>
    </header>
  );
}
