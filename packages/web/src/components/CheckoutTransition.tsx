import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { log } from "@garuda/log";
import {
  T_FDUR,
  T_PEAK,
  T_TLEN,
  contentLocked,
  halftoneLayout,
  linkHalftone,
  releaseHalftone,
  shouldPlayHalftone,
  shouldRevealReceipt,
  transitionPhase,
  type HalftoneContext,
  type HalftoneGl,
  type HalftoneHandles,
} from "../lib/checkoutTransition";

type FxWindow = Window & { __checkoutFreeze?: number | null; __checkoutT?: number };

/**
 * Wraps a checkout card and, once `confirmed` becomes true, overlays a WebGL halftone.
 * `onReveal` fires during the peak hold so the receipt can replace the form underneath the dots.
 * Reduced motion and a missing WebGL context skip the overlay and reveal immediately.
 */
export function CheckoutTransition({
  confirmed,
  onReveal,
  children,
  className,
  ...rest
}: {
  confirmed: boolean;
  onReveal: () => void;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onRevealRef = useRef(onReveal);
  onRevealRef.current = onReveal;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!confirmed || !host || !canvas) return;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = (canvas.getContext("webgl", { alpha: true, premultipliedAlpha: false, antialias: false }) ||
        canvas.getContext("experimental-webgl", { alpha: true, premultipliedAlpha: false })) as WebGLRenderingContext | null;
    } catch {
      gl = null;
    }
    if (!shouldPlayHalftone(reduced, Boolean(gl)) || !gl) {
      onRevealRef.current();
      return;
    }

    let linked: { program: unknown; vertex: unknown; fragment: unknown };
    try {
      linked = linkHalftone(gl as unknown as HalftoneContext);
    } catch (err) {
      if (import.meta.env.DEV) log.warn("[checkout] halftone unavailable", err);
      onRevealRef.current();
      return;
    }

    const prog = linked.program as WebGLProgram;
    const buf = gl.createBuffer();
    if (!buf) {
      releaseHalftone(gl as unknown as HalftoneGl, { program: prog, vertex: linked.vertex, fragment: linked.fragment, buffer: null }, !canvas.isConnected);
      onRevealRef.current();
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a");
    const U = {
      res: gl.getUniformLocation(prog, "uRes"),
      card: gl.getUniformLocation(prog, "uCard"),
      rad: gl.getUniformLocation(prog, "uRad"),
      cs: gl.getUniformLocation(prog, "uCS"),
      t: gl.getUniformLocation(prog, "uT"),
      time: gl.getUniformLocation(prog, "uTime"),
      peak: gl.getUniformLocation(prog, "uPeak"),
      dur: gl.getUniformLocation(prog, "uDur"),
    };

    const handles: HalftoneHandles = { program: prog, vertex: linked.vertex, fragment: linked.fragment, buffer: buf };
    let raf = 0;
    let revealed = false;
    let stopped = false;
    let boundW = 0;
    let boundH = 0;
    const t0 = performance.now();

    // Assigning canvas width/height resets the context. Rebind after every resize.
    const bind = (width: number, height: number) => {
      gl!.useProgram(prog);
      gl!.bindBuffer(gl!.ARRAY_BUFFER, buf);
      if (loc >= 0) {
        gl!.enableVertexAttribArray(loc);
        gl!.vertexAttribPointer(loc, 2, gl!.FLOAT, false, 0, 0);
      }
      gl!.enable(gl!.BLEND);
      gl!.blendFunc(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA);
      gl!.uniform1f(U.peak, T_PEAK);
      gl!.uniform1f(U.dur, T_FDUR);
      gl!.viewport(0, 0, width, height);
      boundW = width;
      boundH = height;
    };

    const freeze = (): number | null => {
      if (!import.meta.env.DEV) return null;
      const v = (window as FxWindow).__checkoutFreeze;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    };

    const draw = (t: number) => {
      const rect = host.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(host).borderRadius) || 18;
      const lay = halftoneLayout(rect.width, rect.height, window.devicePixelRatio || 1, radius);
      if (canvas.width !== lay.width || canvas.height !== lay.height) {
        canvas.width = lay.width;
        canvas.height = lay.height;
        boundW = 0;
      }
      if (boundW !== lay.width || boundH !== lay.height) bind(lay.width, lay.height);
      gl!.viewport(0, 0, lay.width, lay.height);
      gl!.uniform2f(U.res, lay.width, lay.height);
      gl!.uniform4f(U.card, 0, 0, lay.width, lay.height);
      gl!.uniform1f(U.rad, lay.radius);
      gl!.uniform1f(U.cs, lay.cell);
      gl!.uniform1f(U.t, t);
      gl!.uniform1f(U.time, t);
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    };

    const frame = () => {
      if (stopped) return;
      const held = freeze();
      const t = held ?? (performance.now() - t0) / 1000;
      if (import.meta.env.DEV) (window as FxWindow).__checkoutT = t;
      const phase = transitionPhase(t);
      host.dataset.fx = phase;
      host.dataset.fxLock = contentLocked(t) ? "1" : "0";
      if (!revealed && shouldRevealReceipt(t)) {
        revealed = true;
        onRevealRef.current();
      }
      if (phase === "clear") {
        canvas.style.visibility = "hidden";
      } else {
        canvas.style.visibility = "visible";
        draw(t);
      }
      if (held == null && t >= T_TLEN) return;
      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      delete host.dataset.fx;
      delete host.dataset.fxLock;
      canvas.style.visibility = "hidden";
      // The canvas is still in the document during a StrictMode remount, so the context stays usable.
      // On a real unmount the node is already gone and the context can be released.
      releaseHalftone(gl as unknown as HalftoneGl, handles, !canvas.isConnected);
      if (import.meta.env.DEV) (window as FxWindow).__checkoutT = undefined;
    };
  }, [confirmed]);

  return (
    <div ref={hostRef} className={["checkout-fx", className].filter(Boolean).join(" ")} {...rest}>
      <div className="checkout-fx-body">
        {children}
      </div>
      <canvas ref={canvasRef} className="checkout-halftone" aria-hidden width={1} height={1} />
    </div>
  );
}

/** Eight-dot spinner used while a payment is confirming. */
export function ConfirmDots() {
  return (
    <span className="confirm-dots" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <i key={i} style={{ ["--i" as string]: String(i) }} />
      ))}
    </span>
  );
}
