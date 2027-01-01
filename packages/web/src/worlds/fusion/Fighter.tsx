import { useEffect, useRef, useState } from "react";
import type { ArtKey } from "../../lib/knight";
import { BIRD, field } from "./field";
import { aspectOf } from "./kit";

const VERT = `#version 300 es
precision highp float;
in vec3 aP; in vec3 aL; uniform float uT, uAlive, uBossX, uRaise, uH, uPitch, uDpr, uBird, uGlow; uniform vec2 uView, uHead; out vec2 vL;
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
  float a = uHead.x*(uBird > .5 ? .3 : .09), per; p = vec3(p.x*cos(a)+p.z*sin(a), p.y, p.z*cos(a)-p.x*sin(a)); per = 1./(1.-p.z*.42);
  vL = vec2(l, heat);
  bool off = l < .012 || abs(aL.z-1.) < .5;
  gl_Position = off ? vec4(2.,2.,0.,1.) : vec4(p.x*per*uH/uView.x*2., (p.y*per*uH+uView.y*-.02)/uView.y*2., 0., 1.);
  gl_PointSize = max(1.6, uPitch*uH*per*fine*(.42+.62*sqrt(l))*1.2)*uDpr*(uGlow > .5 ? 3.6 : 1.);
}`;
const FRAG = `#version 300 es
precision highp float; in vec2 vL; uniform float uHot, uWarm, uGlow; out vec4 o;
void main(){
  vec2 q = gl_PointCoord*2.-1.; float r = dot(q,q), l = clamp(vL.x*uHot,0.,1.), a = smoothstep(1.,.55,r); if(uGlow > .5){ float g = max(0.,1.-r); o = vec4(vec3(1.,.36,.05)*g*g*g*l*.2, 0.); return; }
  if(a < .02) discard;
  vec3 ember = mix(vec3(.30,.09,.01), vec3(1.,.41,.05), smoothstep(.02,.62,l));
  vec3 hot = mix(ember, vec3(1.,.89,.66), smoothstep(.72,.05,r)*smoothstep(.36,1.,l));
  o = vec4(mix(vec3(.957,.957,.965)*(.16+.84*l), hot, clamp(max(vL.y*1.15, uWarm),0.,1.))*a, a*smoothstep(0.,.3,l));
}`;

const SHAPE: Record<string, string> = { 1: "squire", 2: "knight", 3: "paladin", 4: "ascended", pixel: "pixel", phoenix: "phoenix" };

/** The Phoenix and the knights of the home page on the battle card: the same dots and motion, in a small canvas that sleeps when nobody sees it. */
export function Fighter({ who, label, fast, out, hit }: { who: ArtKey | "phoenix"; label: string; fast?: boolean; out?: boolean; hit: number }) {
  const shape = SHAPE[who] ?? "squire", bird = shape === "phoenix";
  const ref = useRef<HTMLDivElement>(null), live = useRef({ fast, out, blow: 0, wake: () => {} });
  const [still, setStill] = useState(field.reduce);
  Object.assign(live.current, { fast, out });
  useEffect(() => live.current.wake(), [out]);
  useEffect(() => { if (hit) live.current.blow = 1; }, [hit]);
  useEffect(() => {
    // a canvas of its own for every start: a released context never comes back on the same one
    const host = ref.current;
    if (!host || still) return;
    const c = document.createElement("canvas"), gl = c.getContext("webgl2", { antialias: false, depth: false, premultipliedAlpha: true });
    host.append(c);
    if (!gl) { c.remove(); setStill(true); return; }
    const p = gl.createProgram()!;
    for (const [t, s] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh); }
    gl.bindAttribLocation(p, 0, "aP"); gl.bindAttribLocation(p, 1, "aL"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn("battle dots off", gl.getProgramInfoLog(p)); c.remove(); setStill(true); return; }
    const u = (k: string) => gl.getUniformLocation(p, k), U = { t: u("uT"), alive: u("uAlive"), x: u("uBossX"), raise: u("uRaise"), h: u("uH"), pitch: u("uPitch"), dpr: u("uDpr"), view: u("uView"), head: u("uHead"), hot: u("uHot"), bird: u("uBird"), warm: u("uWarm"), glow: u("uGlow") };
    gl.useProgram(p); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform1f(U.x, 0); gl.uniform1f(U.raise, bird ? 0.6 : 0); gl.uniform1f(U.bird, bird ? 1 : 0);
    const dpr = Math.min(2, devicePixelRatio || 1);
    let raf = 0, seen = true, dead = false, n = 0, W = 0, H = 0, t = 2, last = 0, hx = 0, hy = 0, tx = 0, ty = 0;
    const draw = (now: number) => {
      raf = 0;
      if (dead || !n || !W) return;
      const q = live.current, dt = Math.min(0.05, (now - last) / 1000), down = q.out; last = now;
      t += dt * (q.fast ? 1.9 : 1); q.blow *= Math.exp(-dt * 3.2);
      hx += (tx - hx) * Math.min(1, dt * 3.2); hy += (ty - hy) * Math.min(1, dt * 3.2);
      gl.viewport(0, 0, c.width, c.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(U.t, t); gl.uniform1f(U.alive, down ? 0 : 1); gl.uniform2f(U.view, W, H); gl.uniform2f(U.head, hx + Math.sin(t * 60) * q.blow * 0.5, hy); gl.uniform1f(U.h, bird ? Math.min(H * 0.84, W / 1.62) : Math.min(H * 0.97, (W * 0.96) / aspectOf(shape))); gl.uniform1f(U.dpr, dpr); gl.uniform1f(U.hot, 1 + q.blow * 0.8); gl.uniform1f(U.warm, bird ? 1 : q.blow * 0.7);
      gl.uniform1f(U.glow, 0); gl.drawArrays(gl.POINTS, 0, n);
      if (bird && !down) { gl.blendFunc(gl.ONE, gl.ONE); gl.uniform1f(U.glow, 1); gl.drawArrays(gl.POINTS, 0, n); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
      if (seen && !document.hidden && !down) raf = requestAnimationFrame(draw);
    };
    const wake = live.current.wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(draw); } };
    void field.make(shape, bird ? 2600 : 5200).then((s) => {
      if (dead) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, s.data, gl.STATIC_DRAW);
      for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12); }
      gl.uniform1f(U.pitch, s.pitch); n = s.data.length / 6; wake();
    }, () => setStill(true));
    const ro = new ResizeObserver(([e]) => { W = e!.contentRect.width; H = e!.contentRect.height; c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); wake(); });
    const io = new IntersectionObserver(([e]) => { seen = e!.isIntersecting; if (seen) wake(); });
    const move = (e: PointerEvent) => { tx = (e.clientX / innerWidth) * 2 - 1; ty = (e.clientY / innerHeight) * 2 - 1; };
    ro.observe(c); io.observe(c); document.addEventListener("visibilitychange", wake); addEventListener("pointermove", move, { passive: true });
    return () => { dead = true; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener("visibilitychange", wake); removeEventListener("pointermove", move); gl.getExtension("WEBGL_lose_context")?.loseContext(); c.remove(); };
  }, [still, shape, bird]);
  return <div ref={ref} className="fu-fig" role="img" aria-label={label}>{still && <img src={`/art/worlds/fusion/card-${shape}.webp?v=6`} alt="" />}</div>;
}
