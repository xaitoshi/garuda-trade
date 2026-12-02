import { useEffect, useRef } from "react";
import { attachSandboxHeroField } from "../lib/sandboxHeroField";

export function SandboxHeroField({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    return attachSandboxHeroField(canvas);
  }, []);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
