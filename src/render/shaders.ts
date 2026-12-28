/** All positions are stage coordinates: (0,0) top left, (1,1) bottom right. */

export const PULSES = 8;

const TO_CLIP = `vec4(p.x * 2. - 1., 1. - p.y * 2., 0., 1.)`;

export const FULLSCREEN = `
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = ${TO_CLIP};
}`;

/** Light left hanging in the air: last frame, drifted by a slow flow and dimmed. */
export const TRAIL = `
in vec2 uv; out vec4 color;
uniform sampler2D last; uniform float time, aspect, dt;
void main() {
  vec2 q = vec2(uv.x * aspect, uv.y);
  vec2 flow = vec2(sin(q.y * 9. + time * .7) + sin(q.y * 17. - time), cos(q.x * 11. - time * .6) - 1.1);
  vec2 from = uv - flow * dt * vec2(.018 / aspect, .02);
  vec3 c = texture(last, vec2(from.x, 1. - from.y)).rgb;
  // The small subtraction clears the residue 8-bit colour cannot fade by itself.
  color = vec4(max(c * exp(-dt * 3.1) - .0035, 0.), 1.);
}`;

/** The camera, re-lit as a dark studio, with everything that belongs behind the hands. */
export const BACKDROP = `
in vec2 uv; out vec4 color;
uniform sampler2D video, trail;
uniform float time, aspect, videoAspect, presence, level, muted, ladder, top, bottom, beat;
uniform vec3 room[3];             // the light in the room, from the instrument's colours
uniform vec4 pulses[${PULSES}];   // x, y, age, strength
uniform vec3 tints[${PULSES}];
uniform vec4 lanes[3];            // step, glow, tip x, 1 to light the whole width
uniform vec3 laneTints[3];

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }

vec3 camera(vec2 p) {
  float scale = max(1., aspect / videoAspect);
  vec2 size = vec2(videoAspect * scale / aspect, scale);
  return texture(video, vec2(.5 - (p.x - .5) / size.x, .5 + (p.y - .5) / size.y)).rgb;
}

void main() {
  vec2 q = vec2(uv.x * aspect, uv.y);
  vec2 push = vec2(0.);
  vec3 rings = vec3(0.);
  for (int i = 0; i < ${PULSES}; i++) {
    vec4 u = pulses[i];
    if (u.w <= 0.) continue;
    vec2 d = q - vec2(u.x * aspect, u.y);
    float r = length(d) + 1e-4;
    float radius = .03 + u.z * .62 - u.z * u.z * .14;
    float life = exp(-u.z * 2.7) * u.w;
    float edge = r - radius;
    float ring = exp(-edge * edge * 2600.) + .45 * exp(-pow(edge + .045, 2.) * 1800.);
    push += d / r * ring * life * .022;
    rings += tints[i] * (ring * life * .75 + exp(-r * r * 26.) * life * life * .22);
  }

  // Slow light in the room, always there, rising with the music.
  float a = sin(q.x * 3.1 + time * .21 + sin(q.y * 2.3 - time * .13) * 1.6);
  float b = sin(q.y * 3.7 - time * .17 + sin(q.x * 2.9 + time * .11) * 1.9);
  vec3 air = room[0] * smoothstep(-.2, 1.2, a) * .34 + room[1] * smoothstep(-.1, 1.3, b) * .3
           + room[2] * smoothstep(.55, 1.6, a * b + uv.y * .7) * .3;
  air *= .5 + level * 1.5 + beat * .9;
  // The beat rises from below, where it cannot cover the hands.
  float floorLight = exp(-(1. - uv.y) * (7. - beat * 3.));
  air += mix(room[0], room[1], uv.x) * floorLight * beat * .55;
  vec3 c = vec3(.012, .013, .035) + air * mix(1., .42 + beat * .3, presence);

  if (presence > 0.) {
    vec3 cam = camera(uv - push / vec2(aspect, 1.));
    float l = dot(cam, vec3(.3, .59, .11));
    l = smoothstep(.03, .95, l);
    vec3 graded = mix(vec3(.02, .025, .08), vec3(.17, .22, .58), l);
    graded = mix(graded, vec3(.52, .58, .92), l * l * .6);
    c += graded * presence * .62;
  }
  c *= mix(1., .45, muted);

  // One faint line per note, brightening where a hand is pointing.
  if (ladder > 0. && uv.y > top && uv.y < bottom) {
    float s = (bottom - uv.y) / (bottom - top) * ladder;
    float line = exp(-pow((fract(s) - .5) / ladder * (bottom - top) * 900., 2.));
    c += vec3(.35, .42, .8) * line * .1 * presence;
    for (int i = 0; i < 3; i++) {
      float here = step(abs(floor(s) - lanes[i].x), .1) * lanes[i].y;
      float near = max(lanes[i].w, exp(-abs(uv.x - lanes[i].z) * 3.2));
      c += laneTints[i] * here * (line * .85 + .13) * (.25 + near);
    }
  }

  c += rings + texture(trail, vec2(uv.x, 1. - uv.y)).rgb;
  float v = length((uv - .5) * vec2(.95, 1.05));
  c *= 1. - smoothstep(.38, .85, v) * .72;
  c += (hash(uv * 713. + fract(time)) - .5) * .012;
  color = vec4(c, 1.);
}`;

export const LINE_VERTEX = `
layout(location=0) in vec2 p; layout(location=1) in float side; layout(location=2) in vec4 tint;
out float across; out vec4 col;
void main() { across = side; col = tint; gl_Position = ${TO_CLIP}; }`;

export const LINE = `
in float across; in vec4 col; out vec4 color;
void main() {
  float d = abs(across);
  float glow = exp(-d * d * 9.) * .5 + smoothstep(.24, .08, d);
  color = vec4(col.rgb * col.a * glow, 0.);
}`;

export const DOT_VERTEX = `
layout(location=0) in vec2 p; layout(location=1) in float size; layout(location=2) in vec4 tint;
uniform float pixels; out vec4 col;
void main() { col = tint; gl_Position = ${TO_CLIP}; gl_PointSize = size * pixels; }`;

export const DOT = `
in vec4 col; out vec4 color;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float glow = max(0., exp(-d * d * 5.) - .007);
  color = vec4((col.rgb * glow + vec3(smoothstep(.3, .05, d) * .6)) * col.a, 0.);
}`;

/** The energy field around a palm: a breathing ring that reacts to the sound. */
export const ORB_VERTEX = `
uniform vec2 centre; uniform float radius, aspect; out vec2 at;
void main() {
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vec2 p = centre + at * radius * vec2(1. / aspect, 1.);
  gl_Position = ${TO_CLIP};
}`;

export const ORB = `
in vec2 at; out vec4 color;
uniform vec3 tint, tint2; uniform float time, power, level, closeness;
void main() {
  float r = length(at), t = atan(at.y, at.x);
  float wobble = sin(t * 3. + time * 1.7) * .02 + sin(t * 7. - time * 2.3) * (.01 + level * .06)
               + sin(t * 13. + time * 3.1) * level * .035;
  float edge = r - (.62 - closeness * .16 + wobble);
  float ring = exp(-edge * edge * 700.) + .3 * exp(-edge * edge * 60.);
  float second = r - (.76 - closeness * .1 - wobble * 1.4);
  ring += .4 * exp(-second * second * 1600.);
  float haze = exp(-r * r * 5.) * (.1 + level * .3);
  vec3 c = mix(tint, tint2, .5 + .5 * sin(t + time * .8));
  color = vec4(c * (ring * .8 + haze) * power * smoothstep(1., .86, r), 0.);
}`;
