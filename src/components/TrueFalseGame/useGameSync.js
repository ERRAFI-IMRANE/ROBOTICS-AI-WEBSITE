import { useCallback, useEffect, useRef, useState } from "react";
import { newestGameSnapshot } from "../../lib/trueFalseGame";

// One request at a time. Pause hidden tabs and clean up on route changes.
// A command invalidates older poll responses, so a late read cannot undo a vote/reveal.
export function useGameSync(load, enabled = true) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const pending = useRef(false);
  const active = useRef(false);
  const latestRefresh = useRef(null);

  const replace = useCallback((next) => {
    generation.current += 1;
    setData((current) => newestGameSnapshot(current, next));
    setLoading(false);
    setError("");
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled || pending.current) return;
    pending.current = true;
    const version = generation.current;
    try {
      const next = await load();
      if (version === generation.current) { setData((current) => newestGameSnapshot(current, next)); setError(""); }
    } catch (failure) {
      if (version === generation.current) setError(failure.message || "Could not refresh the game.");
    } finally {
      pending.current = false;
      if (version === generation.current) setLoading(false);
      else if (active.current) queueMicrotask(() => { if (active.current) void latestRefresh.current?.(); });
    }
  }, [load, enabled]);
  latestRefresh.current = refresh;

  useEffect(() => {
    active.current = enabled;
    generation.current += 1;
    setData(null);
    setError("");
    setLoading(true);
    if (!enabled) return;
    void refresh();
    const tick = () => { if (document.visibilityState !== "hidden") void refresh(); };
    const timer = window.setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      active.current = false;
      generation.current += 1;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [enabled, refresh]);

  return { data, loading, error, refresh, replace };
}
