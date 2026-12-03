import { useEffect, useRef } from "react";
import { attachSandboxHeroField } from "../lib/sandboxHeroField";

export function SandboxHeroField({ className = "", listenOnWindow = false }: { className?: string; listenOnWindow?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    return attachSandboxHeroField(canvas, listenOnWindow ? { pointerTarget: window } : {});
  }, [listenOnWindow]);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
