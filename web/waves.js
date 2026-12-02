// web/waves.js — "silk" dot-wave background (#315). A dependency-free WebGL2 port of the `silk` preset of
// React Bits PatternWaves (David Haz; MIT + Commons Clause, see web/LICENSE-react-bits.md). The field math
// (gradient noise, folds, lighting) is the original's; the two-pass render is folded into one pass and the
// pointer ripple is dropped. Dots are white on transparent; CSS owns colour, opacity and the mask.
// Fixed full-viewport canvas behind content. Paused when the tab is hidden, one still frame under
// prefers-reduced-motion, DPR capped at 1.5, nothing at all if WebGL2 is unavailable.
(function () {
  "use strict";
  var c = document.createElement("canvas");
  c.className = "waves"; c.setAttribute("aria-hidden", "true");
  var gl = null;
  try { gl = c.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false }); } catch (e) {}
  if (!gl) return;
  var VS = "#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  var FS = "#version 300 es\nprecision highp float;precision highp int;\n" +
  "uniform vec2 uSize;uniform float uDpr,uTime,uPitch;out vec4 o;\n" +
  "const float FOLDS=5.5,UNIT=520.,AMP=1.,DEPTH=.95,SHINE=.8,CONTRAST=1.2,MARK=.95;\n" +
  "const vec2 HEAD=vec2(.9396926,.3420201);const vec3 LIGHT=vec3(.55,.45,.62);\n" +
  "uvec3 scramble(uvec3 v){v=v*1664525u+1013904223u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;}\n" +
  "vec3 lattice(vec3 q){uvec3 h=scramble(uvec3(ivec3(q)+4096));return vec3(h&65535u)/32767.5-1.;}\n" +
  "float gn(vec3 p){vec3 i=floor(p),f=p-i,u=f*f*f*(f*(f*6.-15.)+10.);\n" +
  "float a=dot(lattice(i),f),b=dot(lattice(i+vec3(1,0,0)),f-vec3(1,0,0)),c=dot(lattice(i+vec3(0,1,0)),f-vec3(0,1,0)),d=dot(lattice(i+vec3(1,1,0)),f-vec3(1,1,0));\n" +
  "float e=dot(lattice(i+vec3(0,0,1)),f-vec3(0,0,1)),g=dot(lattice(i+vec3(1,0,1)),f-vec3(1,0,1)),h=dot(lattice(i+vec3(0,1,1)),f-vec3(0,1,1)),k=dot(lattice(i+vec3(1,1,1)),f-vec3(1,1,1));\n" +
  "return mix(mix(mix(a,b,u.x),mix(c,d,u.x),u.y),mix(mix(e,g,u.x),mix(h,k,u.x),u.y),u.z);}\n" +
  "float surf(vec2 p,float t){vec2 side=vec2(-HEAD.y,HEAD.x);float u=dot(p,HEAD),v=dot(p,side);\n" +
  "float bend=gn(vec3(v*.85,u*.3,t*.05))*1.7+.4*sin(v*1.6+t*.2);float ph=u*FOLDS+bend-t*.45;\n" +
  "float sw=.6+.4*gn(vec3(u*.55+3.,v*.45,t*.04));float fold=sin(ph)+.32*sin(2.*ph+1.3);\n" +
  "float rip=.16*sin(u*FOLDS*2.5+bend*1.9-t*.9+2.1);return(fold+rip)*sw;}\n" +
  "float H(vec2 css){return surf((css-.5*uSize)/UNIT,uTime)*AMP;}\n" +
  "void main(){vec2 cell=floor(gl_FragCoord.xy/uPitch);vec2 ctr=(cell+.5)*uPitch;vec2 css=vec2(ctr.x,uSize.y*uDpr-ctr.y)/uDpr;\n" +
  "float e=max(uPitch/uDpr,4.);float hx=(H(css+vec2(e,0))-H(css-vec2(e,0)))/(2.*e),hy=(H(css+vec2(0,e))-H(css-vec2(0,e)))/(2.*e);\n" +
  "vec3 n=normalize(vec3(-vec2(hx,hy)*UNIT*DEPTH*.4,1.));float dif=clamp(dot(n,LIGHT),0.,1.);\n" +
  "vec3 hw=normalize(LIGHT+vec3(0,0,1));float spec=pow(clamp(dot(n,hw),0.,1.),160.)*SHINE*1.15;\n" +
  "float hol=.7+.3*clamp(H(css)*.5+.5,0.,1.);float tone=clamp(dif*hol*.78+spec,0.,1.);tone=clamp((tone-.42)*CONTRAST+.42,0.,1.);\n" +
  "float level=pow(tone,2.2);vec2 uv=css/uSize;vec2 cc=uv*2.-1.;float fade=1.-smoothstep(.5,1.18,length(cc));\n" +
  "float r=.5*uPitch*MARK*max(sqrt(level),.14);float cov=clamp(.5-(length(gl_FragCoord.xy-ctr)-r),0.,1.);\n" +
  "float a=cov*fade*(.22+.78*level);o=vec4(vec3(a),a);}";
  function sh(t, s) { var x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return gl.getShaderParameter(x, gl.COMPILE_STATUS) ? x : null; }
  var v = sh(gl.VERTEX_SHADER, VS), f = sh(gl.FRAGMENT_SHADER, FS);
  if (!v || !f) return;
  var pg = gl.createProgram(); gl.attachShader(pg, v); gl.attachShader(pg, f); gl.linkProgram(pg);
  if (!gl.getProgramParameter(pg, gl.LINK_STATUS)) return;
  gl.useProgram(pg);
  var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(pg, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  var U = {}; ["uSize", "uDpr", "uTime", "uPitch"].forEach(function (n) { U[n] = gl.getUniformLocation(pg, n); });
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  var mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  var dpr = 1, W = 1, Hh = 1, t = 0, last = 0, raf = 0;
  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5); W = innerWidth; Hh = innerHeight;
    c.width = Math.round(W * dpr); c.height = Math.round(Hh * dpr); gl.viewport(0, 0, c.width, c.height);
  }
  function draw() {
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.uSize, W, Hh); gl.uniform1f(U.uDpr, dpr); gl.uniform1f(U.uTime, t); gl.uniform1f(U.uPitch, Math.round(9 * dpr));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function frame(now) {
    raf = 0; var dt = Math.min(.05, (now - last) / 1000); last = now;
    t += dt * .35; draw(); raf = requestAnimationFrame(frame);
  }
  function sync() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (mq.matches) { draw(); return; }
    if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }
  size(); t = 7; draw();
  document.body.insertBefore(c, document.body.firstChild);
  addEventListener("resize", function () { size(); draw(); });
  document.addEventListener("visibilitychange", sync);
  if (mq.addEventListener) mq.addEventListener("change", sync);
  sync();
})();
