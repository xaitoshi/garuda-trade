import { useEffect, useRef, useState } from "react";
import type { ArtKey } from "../../lib/knight";
import { BIRD, field } from "./field";
import { aspectOf, usePhone } from "./kit";

const VERT = `#version 300 es
precision highp float;
in vec3 aP; in vec3 aL; uniform float uT, uAlive, uBossX, uRaise, uH, uPitch, uDpr, uBird, uGlow, uTurn, uFly, uThin; uniform vec2 uView, uHead; out vec2 vL;
float hash(float n){ return fract(sin(n*12.9898)*43758.5453); }
${BIRD}
void main(){
  float i = float(gl_VertexID), l = aL.x; vec3 p = aP; float fine = 1., heat = aL.y;
  if(uBird > .5) p = bird(aP, hash(i+1.), hash(i*1.7+9.), l);
  else { // the knight breathes, and his eyes burn
    float br = sin(uT*1.3)*uAlive; p *= 1.+br*.009; p.y += br*.006*smoothstep(-.5,.5,p.y);
    if(aL.z > 7.5) fine = .6;
    if(heat < 0.){ float e = uAlive*(.82+.18*sin(uT*3.1)); l = mix(l*.35, 1., e); heat = -heat*e; }
  }
  if(uFly > .001){ // every dot on its own way out, and back
    float h1 = hash(i+3.), h2 = hash(i*1.3+5.), k = uFly*(.35+.9*hash(i*2.1+1.));
    p += (vec3(h1-.5, h2-.45, hash(i*.7+2.)-.5)*1.5 + p*.5)*k; p.y -= k*k*.35; l *= 1.-min(1.,uFly*1.05); fine *= 1.-.4*uFly;
  }
  float a = uHead.x*(uBird > .5 ? .3 : .09) + uTurn, per; p = vec3(p.x*cos(a)+p.z*sin(a), p.y, p.z*cos(a)-p.x*sin(a)); per = 1./(1.-p.z*.42);
  vL = vec2(l, heat);
  bool off = l < .012 || abs(aL.z-1.) < .5 || abs(aL.z-7.) < .5 || (uGlow > .5 && uThin > .5 && mod(float(gl_VertexID), 4.) > .5);
  gl_Position = off ? vec4(2.,2.,0.,1.) : vec4(p.x*per*uH/uView.x*2., (p.y*per*uH+uView.y*-.02)/uView.y*2., 0., 1.);
  gl_PointSize = max(1.6, uPitch*uH*per*fine*(.42+.62*sqrt(l))*1.2)*uDpr*(uGlow > .5 ? 3.6 : 1.);
}`;
const FRAG = `#version 300 es
precision highp float; in vec2 vL; uniform float uHot, uWarm, uGlow, uThin; out vec4 o;
void main(){
  vec2 q = gl_PointCoord*2.-1.; float r = dot(q,q), l = clamp(vL.x*uHot,0.,1.), a = smoothstep(1.,.55,r); if(uGlow > .5){ float g = max(0.,1.-r); o = vec4(vec3(1.,.36,.05)*g*g*g*l*(uThin > .5 ? .6 : .2), 0.); return; }
  if(a < .02) discard;
  vec3 ember = mix(vec3(.30,.09,.01), vec3(1.,.41,.05), smoothstep(.02,.62,l));
  vec3 hot = mix(ember, vec3(1.,.89,.66), smoothstep(.72,.05,r)*smoothstep(.36,1.,l));
  o = vec4(mix(vec3(.957,.957,.965)*(.16+.84*l), hot, clamp(max(vL.y*1.15, uWarm),0.,1.))*a, a*smoothstep(0.,.3,l));
}`;

const SHAPE: Record<string, string> = { 1: "squire", 2: "knight", 3: "paladin", 4: "ascended", pixel: "pixel", phoenix: "phoenix" };
const CARDS = ["squire", "knight", "paladin", "ascended", "pixel", "phoenix"];
/** Solid things turn slowly, so that their depth is seen; the others breathe or fly. */
const SOLID = ["split", "mark", "candles"];

interface DotsProps {
  shape: string; label?: string; className?: string;
  /** How many dots at most. */
  n?: number;
  fast?: boolean; out?: boolean; hit?: number;
  /** The dots gather into the picture when it is first seen and after every change. */
  gather?: boolean;
  /** The picture has burst into its dots. */
  gone?: boolean;
  /** A phone: a cheaper glow. */
  lite?: boolean;
  /** A new number reads the same shape again. */
  rev?: number;
}

/** One picture of dots in a canvas of its own. It moves with the page like any image, starts when it comes near and sleeps when nobody sees it. */
export function Dots({ shape, label, className = "fu-fig", n: most = 9000, fast, out, hit = 0, gather, gone, lite, rev = 0 }: DotsProps) {
  const ref = useRef<HTMLDivElement>(null), live = useRef({ shape, most, fast, out, gather, gone, blow: 0, wake: () => {}, load: () => {} });
  const [still, setStill] = useState(field.reduce);
  Object.assign(live.current, { shape, most, fast, out, gather, gone });
  useEffect(() => live.current.wake(), [out, gone]);
  useEffect(() => { if (hit) live.current.blow = 1; }, [hit]);
  useEffect(() => {
    const host = ref.current;
    if (!host || still) return;
    let stop = () => {};
    // nothing is made for a picture that is still far down the page
    const near = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { near.disconnect(); stop = begin(host, live.current, Boolean(lite), () => setStill(true)); } }, { rootMargin: "70% 0px" });
    near.observe(host);
    return () => { near.disconnect(); stop(); };
  }, [still, lite]);
  useEffect(() => live.current.load(), [shape, rev]);
  return <div ref={ref} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>{still && (CARDS.includes(shape) ? <img src={`/art/worlds/fusion/card-${shape}.webp?v=6`} alt="" /> : shape === "split" ? <b className="fu-split">{Math.round(field.facts.split * 100)}%</b> : shape === "candles" ? null : <img src={shape === "mark" ? "/logo-white.svg" : `/art/worlds/fusion/still-${shape}.webp?v=4`} alt="" />)}</div>;
}

type Live = { shape: string; most: number; fast?: boolean; out?: boolean; gather?: boolean; gone?: boolean; blow: number; wake: () => void; load: () => void };
function begin(host: HTMLElement, L: Live, lite: boolean, fail: () => void): () => void {
  // a canvas of its own for every start: a released context never comes back on the same one
  const c = document.createElement("canvas"), gl = c.getContext("webgl2", { antialias: false, depth: false, premultipliedAlpha: true });
  if (!gl) { fail(); return () => {}; }
  host.append(c);
  const p = gl.createProgram()!;
  for (const [t, s] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh); }
  gl.bindAttribLocation(p, 0, "aP"); gl.bindAttribLocation(p, 1, "aL"); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn("battle dots off", gl.getProgramInfoLog(p)); c.remove(); fail(); return () => {}; }
  const u = (k: string) => gl.getUniformLocation(p, k), U = { t: u("uT"), alive: u("uAlive"), x: u("uBossX"), raise: u("uRaise"), h: u("uH"), pitch: u("uPitch"), dpr: u("uDpr"), view: u("uView"), head: u("uHead"), hot: u("uHot"), bird: u("uBird"), warm: u("uWarm"), glow: u("uGlow"), turn: u("uTurn"), fly: u("uFly"), thin: u("uThin") };
  gl.useProgram(p); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform1f(U.x, 0); gl.uniform1f(U.thin, lite ? 1 : 0);
  const buf = gl.createBuffer()!;
  let dpr = Math.min(2, devicePixelRatio || 1);
  let raf = 0, seen = false, dead = false, n = 0, W = 0, H = 0, t = 2, last = 0, hx = 0, hy = 0, tx = 0, ty = 0, now_ = "", bird = false, fly = L.gather ? 1 : 0, call = 0, slow = 16;
  const size = () => { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); };
  const draw = (now: number) => {
    raf = 0;
    if (dead || !n || !W) return;
    const raw = now - last, dt = Math.min(0.05, raw / 1000), down = L.out; last = now;
    // a slow phone gets fewer pixels, not fewer frames
    if (raw > 0 && raw < 200) slow = slow * 0.95 + raw * 0.05;
    if (slow > 24 && dpr > 1.1) { dpr = Math.max(1, dpr * 0.75); slow = 16; size(); }
    t += dt * (L.fast ? 1.9 : 1); L.blow *= Math.exp(-dt * 3.2);
    const to = L.gone ? 1 : 0;
    fly = to > fly ? Math.min(1, fly + dt * 1.05) : Math.max(0, fly - dt * 1.15);
    hx += (tx - hx) * Math.min(1, dt * 3.2); hy += (ty - hy) * Math.min(1, dt * 3.2);
    gl.viewport(0, 0, c.width, c.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(U.t, t); gl.uniform1f(U.alive, down ? 0 : 1); gl.uniform2f(U.view, W, H); gl.uniform2f(U.head, hx + Math.sin(t * 60) * L.blow * 0.5, hy); gl.uniform1f(U.h, bird ? Math.min(H * 0.84, W / 1.62) : Math.min(H * 0.97, (W * 0.96) / aspectOf(now_))); gl.uniform1f(U.dpr, dpr); gl.uniform1f(U.hot, 1 + L.blow * 0.8); gl.uniform1f(U.warm, bird ? 1 : L.blow * 0.7);
    gl.uniform1f(U.turn, SOLID.includes(now_) ? (now_ === "candles" ? -0.3 : 0) + Math.sin(t * 0.7) * 0.22 : 0); gl.uniform1f(U.fly, L.gone ? 1 - (1 - fly) ** 2 : fly * fly);
    gl.uniform1f(U.glow, 0); gl.drawArrays(gl.POINTS, 0, n);
    if (bird && !down) { gl.blendFunc(gl.ONE, gl.ONE); gl.uniform1f(U.glow, 1); gl.drawArrays(gl.POINTS, 0, n); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
    if (seen && !document.hidden && !(down && fly === to)) raf = requestAnimationFrame(draw);
  };
  const wake = L.wake = () => { if (!raf && seen) { last = performance.now(); raf = requestAnimationFrame(draw); } };
  const load = L.load = () => {
    const shape = L.shape, id = ++call;
    void field.make(shape, L.most).then((s) => {
      if (dead || id !== call) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, s.data, gl.STATIC_DRAW);
      for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12); }
      now_ = shape; bird = shape === "phoenix"; if (L.gather) fly = 1;
      gl.uniform1f(U.pitch, s.pitch); gl.uniform1f(U.raise, bird ? 0.6 : 0); gl.uniform1f(U.bird, bird ? 1 : 0); n = s.data.length / 6; wake();
    }, () => { if (!dead && !n) fail(); });
  };
  load();
  const ro = new ResizeObserver(([e]) => { W = e!.contentRect.width; H = e!.contentRect.height; size(); if (!raf && n) { last = performance.now(); raf = requestAnimationFrame(draw); } });
  const io = new IntersectionObserver(([e]) => { seen = e!.isIntersecting; if (seen) wake(); });
  const move = (e: PointerEvent) => { tx = (e.clientX / innerWidth) * 2 - 1; ty = (e.clientY / innerHeight) * 2 - 1; };
  ro.observe(c); io.observe(c); document.addEventListener("visibilitychange", wake); if (!lite) addEventListener("pointermove", move, { passive: true });
  return () => { dead = true; L.wake = L.load = () => {}; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener("visibilitychange", wake); removeEventListener("pointermove", move); gl.getExtension("WEBGL_lose_context")?.loseContext(); c.remove(); };
}

/** The Phoenix and the knights of the home page on the battle card. */
export function Fighter({ who, label, fast, out, hit }: { who: ArtKey | "phoenix"; label: string; fast?: boolean; out?: boolean; hit: number }) {
  const shape = SHAPE[who] ?? "squire", phone = usePhone();
  return <Dots shape={shape} n={shape === "phoenix" ? 2600 : 5200} label={label} fast={fast} out={out} hit={hit} lite={phone} />;
}
