/**
 * Halftone checkout transition (v4).
 *
 * The clock starts when a real payment reaches the confirmed state. It is not a demo timer.
 *   0.0–0.5  dots arrive
 *   0.5–2.2  peak hold (1.7s). The receipt swaps in underneath at T_SWAP, while the card is covered.
 *   2.2–5.7  shapeless mist dissolve, 3.5s sine ease-in-out. No rings, edges, rim, or fire.
 *   5.7      clean receipt. T_TLEN (7.7) is the full transition length, including the settled tail.
 *
 * Each dot's dissolve is 62% low-frequency noise and 38% radial bias from the centre.
 * Fire (#ff5f01) is only on the biggest dots and is gone by the start of the dissolve.
 */

export const T_ARRIVE = 0.5;
export const T_PEAK = 2.2;
export const T_FDUR = 3.5;
export const T_SWAP = 2.0;
export const T_TLEN = 7.7;
export const T_CLEAR = T_PEAK + T_FDUR;

/** Prototype weights: radial bias, then low-frequency noise. They sum to 1. */
export const RADIAL_WEIGHT = 0.38;
export const NOISE_WEIGHT = 0.62;

/** Fire eases out over the last 0.28s of the hold and is absent for the whole dissolve. */
export const FIRE_OUT = 0.28;

export const CONFIRMING_LABEL = "Confirming\u2026";

export type TransitionPhase = "idle" | "arrive" | "hold" | "dissolve" | "clear";

export function transitionPhase(t: number): TransitionPhase {
  if (t < 0) return "idle";
  if (t < T_ARRIVE) return "arrive";
  if (t < T_PEAK) return "hold";
  if (t < T_CLEAR) return "dissolve";
  return "clear";
}

/** Sine ease-in-out, the dissolve curve. */
export function sineEase(t: number): number {
  const x = clamp01(t);
  return 0.5 - 0.5 * Math.cos(Math.PI * x);
}

/** 0 at the start of the dissolve, 1 at the end, sine ease-in-out. */
export function dissolveEase(t: number): number {
  return sineEase((t - T_PEAK) / Math.max(T_FDUR, 0.001));
}

/**
 * Where this dot sits in the dissolve. `radial` is 0 at the centre and 1 at the far corner.
 * `noise` is the low-frequency field, 0..1. Result is 0..1.
 */
export function fadeDriver(radial: number, noise: number): number {
  return clamp01(RADIAL_WEIGHT * radial + NOISE_WEIGHT * noise);
}

/** 1 while fire may show, 0 from T_PEAK onward (smoothstep over FIRE_OUT). */
export function fireGate(t: number): number {
  return 1 - smoothstep(T_PEAK - FIRE_OUT, T_PEAK, t);
}

/** The receipt is swapped in during the hold, before any dot starts to leave. */
export function shouldRevealReceipt(t: number): boolean {
  return t >= T_SWAP;
}

/** Clicks pass through again once the dissolve is far enough to read the receipt (35% of the fade). */
export function contentLocked(t: number): boolean {
  return t >= 0 && t < T_PEAK + T_FDUR * 0.35;
}

export function showConfirmingSpinner(step: string, done: boolean, revealed: boolean): boolean {
  return step === "confirming" || (done && !revealed);
}

/** Skip the overlay. The receipt shows at once. */
export function shouldPlayHalftone(reducedMotion: boolean, webgl: boolean): boolean {
  return !reducedMotion && webgl;
}

export type KnightMintStatus = "pending" | "minted" | "failed";

/** Network row. Garuda settles on Solana. */
export function checkoutNetworkLabel(cluster: string | undefined): string {
  if (cluster === "devnet") return "Solana devnet";
  if (cluster === "testnet") return "Solana testnet";
  return "Solana";
}

/** Explorer link for a real cluster. Stub and unknown clusters have nothing to open. */
export function checkoutExplorerUrl(signature: string | undefined, cluster: string | undefined): string | null {
  if (!signature || !cluster) return null;
  if (cluster !== "devnet" && cluster !== "testnet" && !cluster.startsWith("mainnet")) return null;
  const q = cluster.startsWith("mainnet") ? "" : `?cluster=${cluster}`;
  return `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${q}`;
}

/** Shown only when the order actually carries a mint status. */
export function knightMintLabel(status: KnightMintStatus | undefined): string | null {
  if (status === "pending") return "Minting";
  if (status === "minted") return "Minted";
  if (status === "failed") return "Mint delayed";
  return null;
}

/** Device-pixel layout for a canvas that sits on the card. DPR is capped at 2, cells stay at least 4px. */
export function halftoneLayout(cssWidth: number, cssHeight: number, dpr: number, radiusPx: number): {
  width: number;
  height: number;
  dpr: number;
  cell: number;
  radius: number;
} {
  const px = Math.min(Math.max(dpr || 1, 1), 2);
  return {
    width: Math.max(1, Math.round(Math.max(0, cssWidth) * px)),
    height: Math.max(1, Math.round(Math.max(0, cssHeight) * px)),
    dpr: px,
    cell: Math.max(4, Math.round(6 * px * 0.95)),
    radius: Math.max(0, radiusPx) * px,
  };
}

export interface HalftoneGl {
  detachShader(program: unknown, shader: unknown): void;
  deleteShader(shader: unknown): void;
  deleteProgram(program: unknown): void;
  deleteBuffer(buffer: unknown): void;
  getExtension(name: string): { loseContext(): void } | null;
}

export interface HalftoneHandles {
  program: unknown;
  vertex: unknown;
  fragment: unknown;
  buffer: unknown;
}

/** Delete the program, shaders, and buffer. Lose the context only when the canvas is gone. */
export function releaseHalftone(gl: HalftoneGl, handles: HalftoneHandles, lose: boolean): void {
  gl.detachShader(handles.program, handles.vertex);
  gl.detachShader(handles.program, handles.fragment);
  gl.deleteShader(handles.vertex);
  gl.deleteShader(handles.fragment);
  gl.deleteProgram(handles.program);
  gl.deleteBuffer(handles.buffer);
  if (lose) gl.getExtension("WEBGL_lose_context")?.loseContext();
}

const VS = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

/**
 * Dot field only. The card underneath is the real DOM, so the canvas is transparent
 * everywhere a dot is not. No card texture, no ring, no rim.
 */
const FS = [
  "precision highp float;",
  "uniform vec2 uRes;uniform vec4 uCard;uniform float uRad,uCS,uT,uTime,uPeak,uDur;",
  "const vec3 G0=vec3(.173,.176,.188);const vec3 G1=vec3(.373,.353,.357);const vec3 G2=vec3(.58,.561,.565);",
  "const vec3 G3=vec3(.949,.941,.941);const vec3 G4=vec3(.957,.957,.961);const vec3 FIRE=vec3(1.,.373,.004);",
  "float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}",
  "float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);",
  " return mix(mix(h21(i),h21(i+vec2(1.,0.)),f.x),mix(h21(i+vec2(0.,1.)),h21(i+vec2(1.,1.)),f.x),f.y);}",
  "float fbm(vec2 p){return .55*vn(p)+.3*vn(p*2.03+7.1)+.15*vn(p*4.1+3.3);}",
  "float sdRB(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}",
  "vec3 ramp(float g){",
  " if(g<.28)return mix(G0,G1,g/.28);",
  " if(g<.55)return mix(G1,G2,(g-.28)/.27);",
  " if(g<.82)return mix(G2,G3,(g-.55)/.27);",
  " return mix(G3,G4,(g-.82)/.18);}",
  "void main(){",
  " vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);",
  " vec2 o=uCard.xy;vec2 hf=uCard.zw*.5;vec2 ctr=o+hf;",
  " vec2 idx=floor((p-o)/max(uCS,1.));vec2 cc=o+(idx+.5)*uCS;",
  " float nz=fbm(idx*.045+vec2(3.,5.));",
  " float yb=clamp((cc.y-o.y)/max(uCard.w,1.),0.,1.);",
  " float arrive=clamp((uT-(1.-yb)*.32-nz*.16)/.2,0.,1.);",
  " float sd0=sdRB(cc-ctr,hf,uRad);",
  " float r=length(cc-ctr);",
  " float rMax=max(length(hf),1.);",
  " float tc=clamp((uT-uPeak)/max(uDur,.001),0.,1.);",
  " float te=.5-.5*cos(3.14159265*tc);",
  " float mist=fbm(idx*.014+vec2(4.1,9.3));",
  " float mist2=fbm(idx*.038+vec2(-uTime*.035,uTime*.025)+11.);",
  " float seed=h21(idx+7.2);",
  " float tLoc=clamp(.38*r/(rMax*1.28)+.62*(.52*mist+.35*mist2+.13*seed),0.,1.);",
  " float start=tLoc*.10;",
  " float fade=1.-smoothstep(start,start+.90,te);",
  " fade=pow(max(fade,0.),.6);",
  " float cov=mix(arrive,arrive*fade,step(uPeak,uT));",
  " cov*=1.-smoothstep(.1*uCS,1.7*uCS,sd0);",
  " if(cov<.004){gl_FragColor=vec4(0.,0.,0.,0.);return;}",
  " float amp=1.-smoothstep(uPeak,uPeak+uDur,uT)*.70;",
  " float n=fbm(idx*.034+vec2(uTime*.32,-uTime*.55));",
  " n=.5+(n-.5)*2.1*amp;",
  " n+=(h21(idx+floor(uTime*18.))-.5)*.26*amp;",
  " n=clamp(n,0.,1.);",
  " float L=fbm(idx*.02+vec2(1.7,2.3));",
  " float v=clamp(.58*n+.5*L+.1,0.,1.);",
  " float rr=cov*(.07+.62*v);",
  " float rad=rr*uCS;",
  " float dist=length(p-cc);",
  " float a=smoothstep(rad+.7,rad-.7,dist)*smoothstep(.15,.7,rad);",
  " a*=mix(1.,fade,.9);",
  " float g=clamp(.1+.66*n+.42*L,0.,1.);",
  " vec3 dc=ramp(g);",
  " float hn=fbm(idx*.02+vec2(-uTime*.18,uTime*.27)+17.);",
  " float uHot=min(uT,.85);",
  " vec2 ac=ctr+vec2(0.,(.9-uHot*.55)*hf.y);",
  " float ar=1.-length((cc-ac)/(hf*vec2(1.05,.8)));",
  " float hot=smoothstep(.56,.84,.3*hn+.8*ar+.16*n)*smoothstep(.3,.58,rr);",
  " hot*=1.-smoothstep(uPeak-.28,uPeak,uT);",
  " dc=mix(dc,FIRE*(.62+.38*g),hot);",
  " gl_FragColor=vec4(dc,a*.97);",
  "}",
].join("\n");

export const HALFTONE_VS = VS;
export const HALFTONE_FS = FS;

export interface HalftoneContext {
  createShader(type: number): unknown;
  shaderSource(shader: unknown, source: string): void;
  compileShader(shader: unknown): void;
  getShaderParameter(shader: unknown, pname: number): boolean;
  getShaderInfoLog(shader: unknown): string | null;
  createProgram(): unknown;
  attachShader(program: unknown, shader: unknown): void;
  linkProgram(program: unknown): void;
  getProgramParameter(program: unknown, pname: number): boolean;
  getProgramInfoLog(program: unknown): string | null;
  deleteShader(shader: unknown): void;
  VERTEX_SHADER: number;
  FRAGMENT_SHADER: number;
  COMPILE_STATUS: number;
  LINK_STATUS: number;
}

/** Compile and link. Throws if the driver refuses the shader, so the caller can fall back. */
export function linkHalftone(gl: HalftoneContext): { program: unknown; vertex: unknown; fragment: unknown } {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(log || "shader compile failed");
    }
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, VS);
  const fragment = compile(gl.FRAGMENT_SHADER, FS);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error(log || "program link failed");
  }
  return { program, vertex, fragment };
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
