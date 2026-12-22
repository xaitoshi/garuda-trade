import { useEffect, useRef, useState } from "react";

export function usePoll<T>(fn: () => Promise<T>, ms: number, key: string, enabled = true) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const fnRef = useRef(fn);

  useEffect(() => {
    fnRef.current = fn;
  }, [fn]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const run = async () => {
      try {
        const next = await fnRef.current();
        if (!alive) return;
        setData(next);
        setError(null);
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : "Request failed");
      } finally {
        if (alive) setLoading(false);
      }
    };
    void run();
    const id = setInterval(() => void run(), ms);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [ms, key, enabled]);

  return { data, error, loading, setData };
}
