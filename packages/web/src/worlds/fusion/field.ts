import type { Candle } from "../../lib/types";
import { atlas, away, build, HIT, type Facts, type Shape } from "./shapes";

/**
 * One field of dots for the whole site. Every particle has a place and a speed of its own (WebGL2 transform feedback) and is
 * pulled by a spring to its place in the current picture, so pictures form, scatter from the pointer and turn into each other.
 */
export interface Place {
  shape: string;
  /** Centre and height of the picture, in CSS pixels of the window. */
  x: number; y: number; h: number;
  /** Base turn, radians. */
  turn?: number; tilt?: number;
}
export interface Frame {
  a: Place;
  /** The next picture and how far the change is (0..1). */
  b?: Place; mix?: number;
  /** How much of the equity line is drawn. */
  reveal?: number;
  /** Health, 1..0: lost dots fall as embers. */
  hpK?: number; hpB?: number;
  /** The boss fight: how far the knight has come (0..1), how far the Phoenix has fallen apart (0..1), how far the towers have moved. */
  lunge?: number; shatter?: number; march?: number;
  /** 0..1, how high the fire at the foot of the window burns. */
  fire?: number;
  /** 0..1, how much light the field has. */
  light?: number;
  /** How much the picture turns after the pointer (1). */
  gain?: number;
}
export type Driver = (w: number, h: number) => Frame | null;

/** How the Phoenix moves. The small one on the battle card uses the same. Needs hash, uT, uAlive, uBossX, uRaise and uHead. */
export const BIRD = `mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c,s,-s,c); }
// The Phoenix is rigged: shoulder, elbow and wrist in each wing, a spine of soft joints in the tail, a neck that follows the pointer.
vec3 bird(vec3 p, float s1, float s2, inout float light){
  float w0 = uT*1.7, ph = w0 + .42*sin(w0), sd = p.x - uBossX < 0. ? -1. : 1.; // the way down is quicker than the way up
  float x = abs(p.x-uBossX), y = p.y; float al = uAlive;
  float wing = smoothstep(.09,.2,x)*smoothstep(-.12,.0,y+x*.35);
  // the legs hang between the wing and the tail: they stay with the body
  float low = step(x,.222)*(1.-smoothstep(0.,.012, y-max(.0,.1-1.7*(x-.09)))); wing *= 1. - low;
  float beat = sin(ph), up = .5-.5*cos(ph);
  // feathers: the further from the arm, the later they answer
  float arm = .2 + .42*smoothstep(.1,.5,x) , hang = clamp(arm - y, 0., .6);
  vec2 q = vec2(x,y);
  // legs of their own: hip, ankle and three talons turn like joints, so nothing stretches; they trail the beat and grip on the way down
  float leg = al*low*step(.05+.012*step(y,.02),x)*step(-.021-1.46*(x-.06),y);
  if(leg > .01){
    vec2 T = x < .122 ? vec2(.113,-.03) : x < .166 ? vec2(.148,-.035) : vec2(.178,-.03);
    float grip = .5+.5*sin(ph-.9), way = x < .122 ? 1. : -1.;
    q = T + rot(way*step(y,-.022)*smoothstep(.006,.035,length(q-T))*(.75*grip-.3))*(q-T);
    q = vec2(.122,-.012) + rot(leg*smoothstep(.02,-.03,y)*(.42*sin(ph-1.5)+.05*sin(uT*2.3+sd)))*(q-vec2(.122,-.012));
    q = vec2(.075,.08) + rot(leg*smoothstep(0.,.05,dot(vec2(x-.075,y-.08),vec2(.44,-.9)))*(.26*sin(ph-.8)+.05*sin(uT*1.1+sd*1.6)))*(q-vec2(.075,.08));
  }
  float flut = sin(ph-1.9-hang*3.2-x*2.4)*.055*hang + sin(uT*5.2+x*26.)*.006*hang;
  q += al*wing*vec2(flut*1.6 - up*hang*.10, flut);
  // wrist, elbow, shoulder
  vec2 J3 = vec2(.47,.33), J2 = vec2(.29,.27), J1 = vec2(.12,.18);
  q = J3 + rot(al*wing*smoothstep(.36,.66,x)*(.50*sin(ph-1.35)-.06))*(q-J3);
  q = J2 + rot(al*wing*smoothstep(.2,.42,x)*(.38*sin(ph-.7)-.08))*(q-J2);
  q = J1 + rot(wing*(al*(.44*beat-.12)+uRaise))*(q-J1);
  float z = p.z + al*wing*cos(ph)*.30*smoothstep(.12,.7,x);
  // tail: a whip that runs down the feathers and fans them
  float t = smoothstep(-.02,-.5,y)*(1.-wing);
  float sway = al*(sin(uT*1.25 - t*2.6)*.115 + sin(uT*.7+1.)*.05)*t*t;
  q.x *= 1. + al*t*(.16*sin(ph-2.2)); q.y += al*t*.05*sin(ph-2.4);
  // neck and head
  float neck = smoothstep(.2,.34,y)*smoothstep(.2,.1,x);
  float side = q.x*sd + sway + al*neck*(uHead.x*.035 + sin(uT*.8)*.012);
  q.y += al*(-.034*sin(ph-.35) + neck*(.012*sin(ph-1.)-uHead.y*.014));
  p = vec3(uBossX + side, q.y, z);
  // sparks peel off the edges, mostly on the way down
  float s3 = hash(s1*917.+s2*31.);
  if(s3 > .925 && al > .5){
    float f = fract(uT*(.10+.12*s2)+s1*9.), g = f*f;
    p.x += sd*f*(.05+.16*s1)*smoothstep(.05,.3,x) + sin(uT*1.3+s2*40.)*.035*f; p.y += f*(-.10+.42*s2) + sin(uT*.9+s1*50.)*.02*f; p.z += f*.2*(s1-.5);
    light = smoothstep(.1,.2,f)*(1.-g)*(.55+.45*sin(uT*7.*s2+s1*40.));
  }
  return p;
}
`;

/** How it breaks under the sword. The small fight of the phone uses the same. Needs BIRD and uShat. */
export const CRACK = `const vec2 HIT = vec2(${HIT.x.toFixed(3)},${HIT.y.toFixed(3)});
// The blow: the crack runs out from the sword, pieces fly, slow down and rain.
vec3 crack(vec3 p, float s1, float s2, inout float light, inout float gly){
  vec2 d = p.xy-HIT; float r = length(d), k = clamp(uShat*1.3-r*.3,0.,1.);
  if(k <= 0.) return p;
  float e = 1.-exp(-2.7*k), a = (hash(s1*77.+s2)-.5)*1.5; vec2 dir = rot(a)*normalize(d+vec2(.02,.03));
  p.xy += dir*e*(.16+1.15*s2*s2)/(.62+r*.5); p.x += e*.12;
  float f = fract(uT*(.07+.09*s1)+s2*5.), rain = smoothstep(.35,.9,k)*step(.35,s1);
  p.y -= k*k*(.18+.62*s1) + rain*f*.55; p.z += (s2-.5)*1.1*e;
  light *= (1.-.3*k)*mix(1., sin(3.14159*f)*1.3, rain); light = min(light+.35*e*(1.-k),1.);
  if(s1 > .5 && k > .02) gly = 33.+floor(hash(s1*31.+s2*7.+floor(uT*(1.+3.*s2)))*32.);
  return p;
}
`;

const UPDATE = `#version 300 es
precision highp float;
in vec2 aPos; in vec2 aVel; in vec2 aLook; in vec3 aA; in vec3 aAl; in vec3 aB; in vec3 aBl;
uniform vec2 uView; uniform float uT, uDt, uMix, uReveal, uSnap, uAlive;
uniform vec4 uBoxA, uBoxB; // x, y, h, turn
uniform vec2 uTilt, uHead, uHp, uShift; uniform vec4 uPtr; uniform float uPtrOn; uniform vec4 uWave; uniform float uEye, uBossX, uRaise, uLunge, uShat, uMarch;
out vec2 vPos; out vec2 vVel; out vec2 vLook;
float hash(float n){ return fract(sin(n*12.9898)*43758.5453); }
float gid;
${BIRD}${CRACK}vec4 place(vec3 p, vec3 l, vec4 box, float tilt, float s1, float s2, out float heat, out float gly){
  gly = 0.;
  float light = l.x, kind = l.z; heat = l.y < 0. ? -l.y*uEye : l.y;
  float fine = kind > 9.5 ? 1.+(kind-10.)*2. : kind > 7.5 ? .6 : 1.; if(kind > 9.5) kind = 3.; else if(kind > 7.5) kind -= 4.;
  if(l.y < 0.) light = mix(light*.35, 1., uEye);
  if(kind > .5 && kind < 1.5){ // dust: the whole window, drifting
    vec2 q = p.xy + vec2(sin(uT*.05+s1*6.3)*.02 + uT*.0016*(s1-.3), uT*.003*(.4+s2));
    q = fract(q+.5)-.5;
    return vec4(uView*.5 + vec2(q.x, -q.y)*uView*1.04 + uHead*vec2(-26.,-18.)*(s2+.2), .5+s2*.5, light*(.75+.25*sin(uT*(.4+s1)+s2*6.)));
  }
  if(kind > 1.5 && kind < 2.5) light *= step(p.x/1.72+.5, uReveal);
  bool boss = kind > 2.5 && kind < 3.5, kn = kind > 3.5 && kind < 4.5;
  if(boss) p = bird(p, s1, s2, light);
  if(kind > 6.5){ // a word rides its feather for a while, lifts off and another takes its place
    float cy = uT*(.10+.06*s2)+s1*7., f = fract(cy);
    p = bird(p, 0., 0., light); p += vec3(sign(p.x-uBossX)*.09*f, .07*f, .1); light = pow(sin(3.14159*f),.5); light *= 1.-smoothstep(.3,.8,uLunge)*(1.-uShat)*step(p.x-uBossX,-.12);
    gly = 1.+floor(hash(floor(cy)+s1*51.)*32.);
  } else if(kind > 5.5){ p.x -= uMarch; light *= (1.-uShat)*smoothstep(1.5,1.,abs(p.x)); }
  else if(kind > 4.5){ // the knight comes in from the left
    float g = 1.-uLunge; p.x -= g*g*2.4 - uShat*.05; p.y += g*.10; light *= smoothstep(.0,.1,uLunge);
    if(l.x > .3) light = min(1., light*1.15);
  }
  if(boss || kind > 6.5) p = crack(p, s1, s2, light, gly);
  if(kn){ float br = sin(uT*1.15)*uAlive; p.xyz *= 1.+br*.007; p.y += br*.004*smoothstep(-.5,.5,p.y); }
  float hp = boss ? uHp.y : kn ? uHp.x : 1.;
  if((boss||kn) && s1 > hp){ // lost: falls as an ember, then is gone
    float f = fract(uT*(.05+.07*s2)+s2*7.); 
    p.y -= f*f*.42; p.x += sin(uT*.6+s2*30.)*.02 + (s2-.5)*.1*f; light *= .5*(1.-f)*step(.62,s2); heat = max(heat,.8);
  }
  float calm = (kind > 3.5 && kind < 5.5) ? .3 : 1.; // a knight only leans after the pointer: a drawing has no sides to show
  float ry = (box.w + uHead.x*.3)*calm, rx = (tilt + uHead.y*.16)*calm;
  vec3 q = vec3(p.x*cos(ry)+p.z*sin(ry), p.y, p.z*cos(ry)-p.x*sin(ry));
  q = vec3(q.x, q.y*cos(rx)-q.z*sin(rx), q.z*cos(rx)+q.y*sin(rx));
  float per = 1./(1.-q.z*.42);
  return vec4(box.xy + vec2(q.x,-q.y)*box.z*per, per*fine, light);
}
void main(){
  gid = float(gl_VertexID);
  float s1 = hash(gid+1.), s2 = hash(gid*1.7+9.);
  float ha, hb, ga, gb;
  vec4 A = place(aA, aAl, uBoxA, uTilt.x, s1, s2, ha, ga), B = place(aB, aBl, uBoxB, uTilt.y, s1, s2, hb, gb);
  float m = clamp(uMix*1.7 - s2*.7, 0., 1.); m = m*m*(3.-2.*m);
  vec4 T = mix(A,B,m); float heat = mix(ha,hb,m);
  float arc = sin(3.14159*m); // on the way it takes a curve
  float an = s1*6.283 + T.x*.004;
  T.xy += arc*vec2(cos(an), sin(an)*.8 - .35)*(40. + 170.*s2);
  heat = max(heat, arc*.75*step(.45,s1)); T.w = max(T.w, arc*.3*step(.5,s2)*step(.02, A.w+B.w));
  vec2 pos = aPos + uShift*step(aAl.z, .5) + uShift*step(1.5, aAl.z), vel = aVel;
  float far = length(T.xy-pos), loose = smoothstep(14.,90.,far); // near its place every dot answers alike, so a moving wing keeps its feathers
  float k = mix(210., mix(52.,130.,s1), loose), c = 2.*sqrt(k)*mix(.9, mix(.58,.85,s2), loose);
  vel += ((T.xy-pos)*k - vel*c)*uDt;
  vec2 d = pos - uPtr.xy; float r2 = dot(d,d), R = 92.;
  float f = exp(-r2/(R*R))*uPtrOn;
  vel += (normalize(d+vec2(.01))*(2600.+3200.*s2) + vec2(-d.y,d.x)*9. + uPtr.zw*5.*s1)*f*uDt;
  float ring = length(pos-uWave.xy) - uWave.z; 
  vel += normalize(pos-uWave.xy+vec2(.01))*exp(-ring*ring/2600.)*uWave.w*(5000.+6000.*s1)*uDt;
  pos += vel*uDt;
  if(uSnap > .5){ pos = T.xy; vel = vec2(0.); }
  bool str = (aAl.z > 4.5 && aAl.z < 5.5) || (aAl.z > 8.5 && aAl.z < 9.5); float gly = m < .5 ? ga : gb;
  heat = max(heat, clamp(length(vel)/1500.-.12,0.,.85)*step(str?.86:.3,s2));
  vPos = pos; vVel = vel; vLook = vec2(T.w > .004 ? min(T.z,3.9)+4.*gly : 0., T.w + floor(clamp(heat,0.,.99)*100.)*4.);
}`;
/** Three passes over the same dots: 0 the dots, 1 the light round the hot ones, 2 the few that are characters. */
const DRAW = `#version 300 es
precision highp float;
in vec2 aPos; in vec2 aLook; uniform vec2 uView, uShake; uniform vec4 uFlash; uniform float uSize, uLight, uBloom, uDpr, uWord; out vec2 vL; out float vG;
void main(){
  float heat = floor(aLook.y/4.)/100., l = aLook.y - floor(aLook.y/4.)*4., g = floor(aLook.x/4.), sc = aLook.x-4.*g;
  vL = vec2(l*uLight, heat); vG = g;
  bool off = l < .012 || sc <= 0. || (uBloom > 1.5 ? g < .5 : g > .5);
  vec2 q = aPos + uShake;
  gl_PointSize = max(1.6, uSize*sc*(.42+.62*sqrt(l))*(1.+.22*step(.3,heat)));
  if(uBloom > 1.5) gl_PointSize = (g < 32.5 ? 66.*uWord : 15.+10.*sc)*uDpr;
  else if(uBloom > .5){
    if(gl_VertexID%2 == 0 || heat < .25 || l < .12) off = true;
    gl_PointSize = uSize*sc*(3.2+3.4*l);
    if(gl_VertexID == 0 && uFlash.z > .01){ off = false; q = uFlash.xy; vL = vec2(uFlash.z, 1.); vG = -1.; gl_PointSize = min(1000., uFlash.w*(1.35-.35*uFlash.z)*uDpr); }
  }
  gl_Position = off ? vec4(2.,2.,0.,1.) : vec4(q.x/uView.x*2.-1., 1.-q.y/uView.y*2., 0., 1.);
}`;
const FRAG = `#version 300 es
precision highp float; in vec2 vL; in float vG; uniform float uBloom; uniform sampler2D uAtlas; out vec4 o;
void main(){
  vec2 q = gl_PointCoord*2.-1.; float r = dot(q,q), l = clamp(vL.x,0.,1.), h = clamp(vL.y*1.15,0.,1.);
  if(uBloom > 1.5){
    float n = floor(vG-.5); vec2 t = (vec2(mod(n,8.),floor(n/8.))+gl_PointCoord)/8.; vec2 s = texture(uAtlas,t).rg;
    vec3 c = n < 32. ? vec3(1.,.93,.78) : mix(vec3(1.,.42,.06), vec3(1.,.9,.7), smoothstep(.3,.8,l));
    float e = smoothstep(.02,.5,l); o = vec4(c*s.r*e, max(s.r, n < 32. ? s.g*.85 : 0.)*e); return;
  }
  if(vG < -.5){ // the flash of the blow: a hot core and a long thin glint
    float g = max(0.,1.-sqrt(r)), ln = exp(-abs(q.y+q.x*.12)*70.)*max(0.,1.-abs(q.x));
    o = vec4((vec3(1.,.42,.08)*g*g*.75 + vec3(1.,.9,.7)*(pow(g,7.)*1.3 + ln*ln*1.2))*l, 0.); return;
  }
  if(uBloom > .5){ float g = max(0.,1.-r); o = vec4(vec3(1.,.36,.05)*g*g*g*l*h*.17, 0.); return; }
  float a = smoothstep(1.,.55,r);
  if(a < .02) discard;
  vec3 cold = vec3(.957,.957,.965)*(.16+.84*l);
  // a hot dot is an LED: cream in the middle, orange at the rim, dark ember when it is weak
  vec3 ember = mix(vec3(.30,.09,.01), vec3(1.,.41,.05), smoothstep(.02,.62,l));
  vec3 hot = mix(ember, vec3(1.,.89,.66), smoothstep(.72,.05,r)*smoothstep(.36,1.,l));
  o = vec4(mix(cold,hot,h)*a, a*smoothstep(.0,.3,l));
}`;
const NOFRAG = `#version 300 es
precision mediump float; out vec4 o; void main(){ o = vec4(0.); }`;

const FLATV = `#version 300 es
void main(){ gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }`;
/** The fire at the end of the page: the same LED dots, read from a rising noise. High at the sides, low under the words. */
const FIRE = `#version 300 es
precision highp float; uniform vec2 uView, uPtr; uniform float uT, uFire, uDpr; out vec4 o;
float h2(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float ns(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x), mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x), f.y); }
void main(){
  float cs = uView.x < 821. ? 6. : 8.; vec2 px = gl_FragCoord.xy/uDpr, c = (floor(px/cs)+.5)*cs, q = (px-c)/(cs*.5);
  vec2 p = c/uView.y; float side = abs(c.x/uView.x*2.-1.), t = uT;
  float top = uFire*mix(.25, .62, smoothstep(.3, 1., side))*(.8+.4*ns(vec2(p.x*2.6, t*.35)));
  vec2 w = vec2(ns(p*3.+vec2(0.,-t*.8)), ns(p*3.+vec2(7.,-t*.7)))-.5;
  float n = ns(p*vec2(4.5,3.4)+w*1.3-vec2(0.,t*1.25))*.58 + ns(p*vec2(10.,7.)+w*2.-vec2(0.,t*2.1))*.28 + ns(p*vec2(21.,14.)-vec2(0.,t*3.1))*.14;
  float a = 1.-p.y/max(top,.001);
  a -= .5*exp(-dot(c-uPtr,c-uPtr)/9000.); // the pointer blows a hole in it
  float l = clamp(a*1.15 + (n-.5)*1.75 - .12, 0., 1.)*smoothstep(0.,.25,a+.1);
  float r = dot(q,q), R = .25+.75*sqrt(l), dot1 = smoothstep(R, R*.55, r)*step(.03,l);
  vec3 col = mix(mix(vec3(.28,.07,.01), vec3(1.,.38,.04), smoothstep(.02,.45,l)), vec3(1.,.9,.62), smoothstep(.5,.95,l));
  o = vec4(col*dot1 + vec3(1.,.33,.04)*l*.13, 0.);
}`;

/** A small picture is made of fewer, rounder dots: a fine grid squeezed small turns into stripes. */
const keyOf = (shape: string, h: number) => (shape !== "dust" && h < 440 ? `${shape}@s` : shape);

interface Prog { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }

class Field {
  canvas = document.createElement("canvas");
  ok = false;
  n = 0;
  private gl!: WebGL2RenderingContext;
  private up!: Prog; private dr!: Prog; private fi!: Prog; private burn = 0; private calm = 0; private touched = 0; private cw = 0; private ch = 0;
  private vao!: WebGLVertexArrayObject; private bare!: WebGLVertexArrayObject;
  private state: WebGLBuffer[] = [];
  private tf: WebGLTransformFeedback[] = [];
  private cur = 0;
  private shapes = new Map<string, { buf: WebGLBuffer; pitch: number }>();
  private asked = new Set<string>();
  private drivers: Driver[] = [];
  private rest: Driver | null = null;
  private raf = 0; private t = 0; private last = 0; private sig = "";
  private W = 0; private H = 0; private dpr = 1; private slow = 0; private first = true;
  private ptr = { x: -999, y: -999, vx: 0, vy: 0, on: 0, want: 0 };
  private head = { x: 0, y: 0, tx: 0, ty: 0 };
  private wave = { x: 0, y: 0, r: 0, p: 0 };
  private flash = { x: 0, y: 0, p: 0, size: 0 }; private tiles!: WebGLTexture;
  private lastA = "dust"; private box = new Map<string, { x: number; y: number }>();
  candles: Candle[] | null = null;
  facts: Facts = { target: 0.1, floor: 0.06, split: 0.8 };
  reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor() {
    this.canvas.className = "al-field";
    this.canvas.setAttribute("aria-hidden", "true");
    // its size is told, not asked for each frame: asking makes the browser lay out the whole page at once
    new ResizeObserver(([e]) => { this.cw = Math.round(e!.contentRect.width); this.ch = Math.round(e!.contentRect.height); }).observe(this.canvas);
  }
  private started = false;
  /** The big field belongs to wide windows. A phone never starts it: there every picture is a small canvas of its own. */
  private start() {
    if (this.started) return;
    this.started = true;
    if (new URLSearchParams(location.search).has("nogl")) return;
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
    if (!gl) return;
    this.gl = gl;
    try { this.setup(); this.ok = true; } catch (e) { console.warn("dot field off", e); }
    this.canvas.addEventListener("webglcontextlost", () => { this.ok = false; document.documentElement.classList.add("al-still"); });
  }

  private prog(vs: string, fs: string, out?: string[]): Prog {
    const gl = this.gl, p = gl.createProgram()!;
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const sh = gl.createShader(t)!;
      gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
      gl.attachShader(p, sh);
    }
    ["aPos", "aVel", "aLook", "aA", "aAl", "aB", "aBl"].forEach((a, i) => gl.bindAttribLocation(p, i, a));
    if (out) gl.transformFeedbackVaryings(p, out, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    const u: Prog["u"] = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i)!.name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }

  private setup() {
    const gl = this.gl;
    this.n = innerWidth < 821 ? 15000 : 30000;
    this.up = this.prog(UPDATE, NOFRAG, ["vPos", "vVel", "vLook"]);
    this.dr = this.prog(DRAW, FRAG); this.fi = this.prog(FLATV, FIRE);
    this.vao = gl.createVertexArray()!; this.bare = gl.createVertexArray()!;
    this.tiles = gl.createTexture()!; this.print();
    const init = new Float32Array(this.n * 6);
    for (let i = 0; i < this.n; i++) { // the first picture gathers from a ring outside the window
      const a = Math.random() * 6.283, r = Math.max(innerWidth, innerHeight) * (0.35 + Math.random() * 0.5);
      init.set([innerWidth * 0.6 + Math.cos(a) * r, innerHeight * 0.5 + Math.sin(a) * r, -Math.sin(a) * 700, Math.cos(a) * 700, 1, 0], i * 6);
    }
    for (let i = 0; i < 2; i++) {
      const b = gl.createBuffer()!, tf = gl.createTransformFeedback()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, init, gl.DYNAMIC_COPY);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, b);
      this.state.push(b); this.tf.push(tf);
    }
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** The characters are printed again when real prices are known. */
  private print() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tiles);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas(this.candles));
    gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  /** Ask for a picture ahead of time. */
  want(shape: string, h = 700) {
    const name = keyOf(shape, h);
    if (!this.ok || this.asked.has(name)) return;
    this.asked.add(name);
    this.make(name).then((s) => this.put(name, s), () => { window.setTimeout(() => this.asked.delete(name), 4000); });
  }
  private worker: Worker | null = null; private calls = new Map<number, (s?: Shape) => void>(); private callId = 0;
  /** Made in the worker; on the page when there is no worker or it fails. */
  async make(key: string, n = this.n): Promise<Shape> {
    if (away(key) && typeof Worker === "function" && typeof OffscreenCanvas === "function") {
      if (!this.worker) {
        this.worker = new Worker(new URL("./shapes.worker.ts", import.meta.url), { type: "module" });
        this.worker.onmessage = (e: MessageEvent<{ id: number; shape?: Shape }>) => { this.calls.get(e.data.id)?.(e.data.shape); this.calls.delete(e.data.id); };
        this.worker.onerror = () => { for (const f of this.calls.values()) f(); this.calls.clear(); };
      }
      const id = ++this.callId, got = await new Promise<Shape | undefined>((res) => {
        const t = window.setTimeout(() => res(undefined), 8000);
        this.calls.set(id, (s) => { clearTimeout(t); res(s); });
        this.worker!.postMessage({ id, key, n, candles: this.candles, facts: this.facts });
      });
      if (got) return got;
    }
    return build(key, n, this.candles, this.facts);
  }
  private put(name: string, s: Shape) {
    if (!this.ok) return;
    const gl = this.gl, old = this.shapes.get(name), buf = old?.buf ?? gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, s.data, gl.STATIC_DRAW); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.shapes.set(name, { buf, pitch: s.pitch });
    this.sig = "";
  }
  /** Real candles arrived: the chart rebuilds itself. */
  setCandles(cs: Candle[]) {
    this.candles = cs;
    if (this.ok) this.print();
    for (const s of ["candles", "fight"]) for (const h of [700, 200]) if (this.asked.delete(keyOf(s, h))) this.want(s, h);
  }

  drive(d: Driver) {
    this.drivers.push(d);
    this.sig = "";
    return () => { this.drivers = this.drivers.filter((x) => x !== d); };
  }
  /** What the field shows when no page asks for a picture. */
  base(d: Driver) { this.rest = d; return () => { if (this.rest === d) this.rest = null; }; }
  burst(x: number, y: number, power = 1) { if (!this.reduce) this.wave = { x, y, r: 0, p: power }; }

  /** The blow itself: light, a wave through the dots, a jolt. */
  strike(x: number, y: number, size: number) { if (this.reduce) return; this.flash = { x, y, p: 1, size }; this.burst(x, y, 1.5); }

  attach(host: HTMLElement) {
    this.start();
    host.append(this.canvas);
    if (!this.ok) { document.documentElement.classList.add("al-still"); return this.blind(); }
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" && e.type === "pointermove" && !e.isPrimary) return;
      const p = this.ptr;
      if (p.want) { p.vx += (e.clientX - p.x) * 6; p.vy += (e.clientY - p.y) * 6; }
      p.x = e.clientX; p.y = e.clientY; p.want = 1; this.touched = performance.now();
      this.head.tx = (e.clientX / innerWidth) * 2 - 1; this.head.ty = (e.clientY / innerHeight) * 2 - 1;
    };
    const down = (e: PointerEvent) => { move(e); this.burst(e.clientX, e.clientY, 0.8); };
    const gone = () => { this.ptr.want = 0; };
    const up = (e: PointerEvent) => { if (e.pointerType === "touch") gone(); };
    addEventListener("pointermove", move, { passive: true });
    addEventListener("pointerdown", down, { passive: true });
    addEventListener("pointerup", up); addEventListener("pointercancel", gone);
    document.documentElement.addEventListener("pointerleave", gone);
    this.last = 0;
    const loop = (now: number) => { this.raf = requestAnimationFrame(loop); this.frame(now); };
    this.raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(this.raf);
      removeEventListener("pointermove", move); removeEventListener("pointerdown", down); removeEventListener("pointerup", up); removeEventListener("pointercancel", gone);
      document.documentElement.removeEventListener("pointerleave", gone);
      this.canvas.remove();
    };
  }

  /** No WebGL: pages still ask where they are (tabs, captions, health), the pictures are stills. */
  private blind() {
    let raf = 0;
    const loop = () => { raf = requestAnimationFrame(loop); if (!document.hidden) this.drivers[this.drivers.length - 1]?.(innerWidth, innerHeight); };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); this.canvas.remove(); };
  }

  private frame(now: number) {
    if (!this.ok || document.hidden) { this.last = now; if (!this.ok) this.drivers[this.drivers.length - 1]?.(innerWidth, innerHeight); return; }
    const gl = this.gl, W = this.cw, H = this.ch;
    if (!W || !H) return;
    // plain dust that nobody touches drifts so slowly that every second frame is enough
    const still = this.calm > 90 && now - this.touched > 1200 && this.wave.p < 0.02;
    if (still && now - this.last < 30) return;
    const raw = this.last ? now - this.last : 16;
    this.last = now;
    // a slow machine gets fewer pixels, not fewer frames
    if (!still) this.slow = this.slow * 0.96 + raw * 0.04;
    if (this.slow > 30 && this.dpr > 1 && now > 6000) { this.dpr = 1; this.W = 0; this.slow = 16; }
    if (W !== this.W || H !== this.H) {
      if (!this.W) this.dpr = this.slow > 30 ? 1 : Math.min(2, devicePixelRatio || 1);
      this.W = W; this.H = H;
      this.canvas.width = Math.round(W * this.dpr); this.canvas.height = Math.round(H * this.dpr);
      this.sig = "";
    }
    const f = (this.drivers[this.drivers.length - 1] ?? this.rest)?.(W, H) ?? { a: { shape: "dust", x: W / 2, y: H / 2, h: H } };
    this.want("dust"); this.want(f.a.shape, f.a.h); if (f.b) this.want(f.b.shape, f.b.h);
    if (this.reduce) { const sig = JSON.stringify(f, (_, v: unknown) => (typeof v === "number" ? Math.round(v * 50) / 50 : v)); if (sig === this.sig) return; this.sig = sig; }

    const have = (p: Place) => (this.shapes.has(keyOf(p.shape, p.h)) ? keyOf(p.shape, p.h) : this.shapes.has(this.lastA) ? this.lastA : "dust");
    const an = have(f.a), bn = f.b ? have(f.b) : an, A = this.shapes.get(an), B = this.shapes.get(bn);
    if (!A || !B) return;
    this.lastA = an; this.calm = an === "dust" && !f.b ? this.calm + 1 : 0;
    const b = f.b ?? f.a, mix = f.b ? (this.reduce ? Math.round(f.mix ?? 0) : (f.mix ?? 0)) : 0;
    // a picture tied to a scrolling element moves with it at once, without the spring
    const was = this.box.get(an); let sx = 0, sy = 0;
    if (was && !f.b) { sx = f.a.x - was.x; sy = f.a.y - was.y; if (Math.abs(sx) + Math.abs(sy) > 900) sx = sy = 0; }
    this.box.clear(); if (!f.b) this.box.set(an, { x: f.a.x, y: f.a.y });

    const dt = Math.min(0.034, raw / 1000), p = this.ptr, hd = this.head, w = this.wave;
    this.t += this.reduce ? 0 : dt;
    p.on += (p.want - p.on) * Math.min(1, dt * 7); p.vx *= 0.86; p.vy *= 0.86;
    hd.x += (hd.tx - hd.x) * Math.min(1, dt * 3.2); hd.y += (hd.ty - hd.y) * Math.min(1, dt * 3.2);
    w.r += dt * 1150; w.p *= Math.exp(-dt * 2.6);
    const fl = this.flash, jolt = fl.p > 0.02 ? fl.p * fl.p * 13 : 0; fl.p *= Math.exp(-dt * 4.2);
    const war = /^(fight|duel)/.test(an) || /^(fight|duel)/.test(bn) ? 1 : 0, seen = mix > 0.5 ? { k: bn, h: b.h } : { k: an, h: f.a.h };
    // the eyes catch fire, burn, blink and go out for a while
    const e = this.t % 9, ig = this.t < 1.1 ? 0 : 1, eye = this.reduce ? 1 : ig * (e > 7.6 ? Math.max(0.12, 1 - (e - 7.6) * 4) : e < 0.5 ? 0.12 + e * 1.76 : Math.abs(e - 4.2) < 0.13 ? 0.15 : 0.9 + 0.1 * Math.sin(this.t * 3.1));

    const U = this.up.u;
    gl.useProgram(this.up.p);
    gl.uniform2f(U.uView!, W, H); gl.uniform1f(U.uT!, this.t); gl.uniform1f(U.uDt!, dt); gl.uniform1f(U.uMix!, mix); gl.uniform1f(U.uReveal!, f.reveal ?? 1);
    gl.uniform1f(U.uSnap!, this.reduce ? 1 : 0); gl.uniform1f(U.uAlive!, this.reduce ? 0 : 1);
    gl.uniform4f(U.uBoxA!, f.a.x, f.a.y, f.a.h, f.a.turn ?? 0); gl.uniform4f(U.uBoxB!, b.x, b.y, b.h, b.turn ?? 0); gl.uniform2f(U.uTilt!, f.a.tilt ?? 0, b.tilt ?? 0);
    gl.uniform2f(U.uHead!, this.reduce ? 0 : hd.x * (f.gain ?? 1), this.reduce ? 0 : hd.y * (f.gain ?? 1)); gl.uniform2f(U.uHp!, f.hpK ?? 1, f.hpB ?? 1); gl.uniform2f(U.uShift!, sx, sy);
    gl.uniform4f(U.uPtr!, p.x, p.y, p.vx, p.vy); gl.uniform1f(U.uPtrOn!, this.reduce ? 0 : p.on); gl.uniform4f(U.uWave!, w.x, w.y, w.r, w.p > 0.02 ? w.p : 0); gl.uniform1f(U.uEye!, eye); gl.uniform1f(U.uBossX!, (mix > 0.5 ? bn : an).startsWith("duel") ? 0.46 : 0);

    gl.uniform1f(U.uRaise!, war * 0.6); gl.uniform1f(U.uLunge!, f.lunge ?? 0); gl.uniform1f(U.uShat!, f.shatter ?? 0); gl.uniform1f(U.uMarch!, f.march ?? 0);

    const S = this.state[this.cur]!, next = 1 - this.cur;
    gl.bindVertexArray(this.vao);
    const st = (i: number, size: number, off: number) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 24, off); };
    gl.bindBuffer(gl.ARRAY_BUFFER, S); st(0, 2, 0); st(1, 2, 8); st(2, 2, 16);
    gl.bindBuffer(gl.ARRAY_BUFFER, A.buf); st(3, 3, 0); st(4, 3, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, B.buf); st(5, 3, 0); st(6, 3, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf[next]!);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, this.n); gl.endTransformFeedback();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const fire = f.fire ?? 0; this.burn = this.reduce ? fire : this.burn + (fire - this.burn) * Math.min(1, dt * 2.4);
    if (this.burn > 0.01) {
      gl.useProgram(this.fi.p); const F = this.fi.u;
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, this.canvas.width, Math.ceil(this.canvas.height * 0.78 * this.burn));
      gl.uniform2f(F.uView!, W, H); gl.uniform2f(F.uPtr!, p.on > 0.1 ? p.x : -9999, H - p.y); gl.uniform1f(F.uT!, this.t); gl.uniform1f(F.uFire!, this.burn); gl.uniform1f(F.uDpr!, this.dpr);
      gl.bindVertexArray(this.bare); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(this.vao); gl.disable(gl.SCISSOR_TEST);
    }
    gl.useProgram(this.dr.p);
    const D = this.dr.u, pa = A.pitch * f.a.h, pb = B.pitch * b.h;
    gl.uniform2f(D.uView!, W, H); gl.uniform1f(D.uLight!, f.light ?? 1); gl.uniform1f(D.uDpr!, this.dpr); gl.uniform1f(D.uWord!, seen.k.startsWith("duel") ? Math.min(1, Math.max(0.5, seen.h / 560)) : W < 821 ? 0.76 : 1);
    gl.uniform2f(D.uShake!, Math.sin(this.t * 91) * jolt, Math.cos(this.t * 77) * jolt); gl.uniform4f(D.uFlash!, fl.x, fl.y, fl.p, fl.size);
    gl.uniform1f(D.uSize!, Math.min(13, Math.max(1.6, (pa + (pb - pa) * mix) * 0.98)) * this.dpr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.state[next]!); st(0, 2, 0); st(1, 2, 8); st(2, 2, 16); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (let i = 3; i < 7; i++) gl.disableVertexAttribArray(i);
    gl.uniform1f(D.uBloom!, 0);
    gl.drawArrays(gl.POINTS, 0, this.n);
    gl.blendFunc(gl.ONE, gl.ONE); gl.uniform1f(D.uBloom!, 1); // the light round the hot dots
    gl.drawArrays(gl.POINTS, 0, this.n);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (war && (W > 820 || !seen.k.startsWith("duel"))) { gl.bindTexture(gl.TEXTURE_2D, this.tiles); gl.uniform1f(D.uBloom!, 2); gl.drawArrays(gl.POINTS, 0, this.n); }
    gl.bindVertexArray(null);
    this.cur = next;
    if (this.first) { this.first = false; document.documentElement.classList.add("al-live"); }
  }
}
export const field = new Field();
