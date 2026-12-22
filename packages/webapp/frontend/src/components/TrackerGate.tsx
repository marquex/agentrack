import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getTrackerHealth, initializeTracker } from "@/api/tracker";

interface TrackerGateProps {
  children: React.ReactNode;
}

export function TrackerGate({ children }: TrackerGateProps) {
  const [initError, setInitError] = useState<string | null>(null);
  const [initializing, setInitializing] = useState(false);
  const health = useQuery({
    queryKey: ["tracker-health"],
    queryFn: getTrackerHealth,
    retry: false,
    refetchOnWindowFocus: true,
  });

  async function handleInitialize() {
    setInitializing(true);
    setInitError(null);
    try {
      await initializeTracker();
      const result = await health.refetch();
      if (result.data?.tracker !== "initialized") {
        setInitError("Initialization completed, but the server still does not report an initialized tracker. Retry the health check or inspect the server logs.");
      }
    } catch (error) {
      setInitError(error instanceof Error ? error.message : "Tracker initialization failed.");
    } finally {
      setInitializing(false);
    }
  }

  if (health.data?.tracker === "initialized") return <>{children}</>;

  const checking = health.isPending && !health.isError;
  return (
    <main className="min-h-screen bg-background px-4 py-12 text-foreground">
      <section className="mx-auto max-w-xl rounded-xl border bg-card p-6 shadow-sm sm:p-8">
        <p className="text-sm font-medium text-muted-foreground">Agentrack tracker</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          {checking ? "Checking tracker…" : health.data?.tracker === "not_initialized" && !health.isError ? "No tracker found" : "Tracker status unavailable"}
        </h1>
        {checking ? (
          <p className="mt-3 text-muted-foreground">Checking the local tracker in the server’s working directory.</p>
        ) : health.data?.tracker === "not_initialized" && !health.isError ? (
          <>
            <p className="mt-3 text-muted-foreground">There is no initialized tracker in the directory where the web server is running.</p>
            <div className="mt-5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
              <p className="font-medium">Initialize a plain local tracker</p>
              <p className="mt-1 text-muted-foreground">This creates a local tracker at the server’s current working directory. It is not a Git worktree and nothing will be published or shared.</p>
              <p className="mt-2 text-muted-foreground">For Git sharing, initialize or open your tracker with the Agentrack CLI separately, then reload this page.</p>
            </div>
            {initError && <p role="alert" className="mt-4 text-sm text-destructive">Initialization failed: {initError}</p>}
            <button
              type="button"
              disabled={initializing}
              onClick={handleInitialize}
              className="mt-5 inline-flex min-h-10 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
            >
              {initializing ? "Initializing…" : "Initialize plain local tracker"}
            </button>
          </>
        ) : (
          <>
            <p className="mt-3 text-muted-foreground">
              {health.data?.tracker === "unavailable"
                ? "A tracker was found, but the server could not read or validate it. Initialization is disabled to avoid changing existing data. Check the server’s access permissions, tracker configuration, and logs; repair or open it with the Agentrack CLI if needed."
                : "The server health check could not confirm tracker status. No tracker changes have been made. Check that the server is reachable and inspect its logs."}
            </p>
            {health.error && <p role="alert" className="mt-3 text-sm text-destructive">{health.error.message}</p>}
            <button
              type="button"
              disabled={health.isFetching}
              onClick={() => { setInitError(null); void health.refetch(); }}
              className="mt-5 inline-flex min-h-10 items-center justify-center rounded-md border px-4 py-2 text-sm font-medium disabled:opacity-60"
            >
              {health.isFetching ? "Checking…" : "Retry health check"}
            </button>
          </>
        )}
      </section>
    </main>
  );
}
