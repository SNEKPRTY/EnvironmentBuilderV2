/**
 * WebGL2 GLSL 300 es shaders for shadow baking, textured/procedural architecture,
 * Schlick Fresnel glazing, instanced splats, GPU-skinned garments, and volumetric atmosphere.
 */

export const SHADOW_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uLightViewProj;
uniform mat4 uModel;
void main() {
  gl_Position = uLightViewProj * (uModel * vec4(aPos, 1.0));
}
`

export const SHADOW_FRAG = `#version 300 es
precision highp float;
void main() {}
`

export const ENV_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aTan;
layout(location = 3) in vec3 aBitan;
layout(location = 4) in vec4 aUvSpanOp;
layout(location = 5) in vec4 aTintEm;
layout(location = 6) in vec4 aIds0;
layout(location = 7) in vec4 aIds1;
layout(location = 8) in vec4 aFgFlag;
layout(location = 9) in vec4 aLabelOrGlass;

uniform mat4 uViewProj;
uniform mat4 uViewMat;
uniform mat4 uModel;
uniform mat4 uLightViewProj;

uniform int uVertexLighting;
uniform vec3 uSunDir;
uniform vec3 uWeatherFlags;
out vec3 vLight;
out vec3 vWorldPos;
out vec3 vNorm;
out vec3 vTan;
out vec3 vBitan;
out vec4 vUvSpanOp;
out vec4 vTintEm;
out vec4 vIds0;
out vec4 vIds1;
out vec3 vFgColor;
out vec4 vLabelOrGlass;
out float vLinearZ;
out vec4 vShadowClip;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  mat3 nm = mat3(uModel);
  vNorm = normalize(nm * aNorm);
  vTan = normalize(nm * aTan);
  vBitan = normalize(nm * aBitan);
  vUvSpanOp = aUvSpanOp;
  vTintEm = aTintEm;
  vLight = vec3(1.0);
  if (uVertexLighting != 0 && aFgFlag.w >= 0.0 && aIds1.x < 0.0 && aIds1.y < 0.5) {
    // Paint a cool ambient ramp with a warmer sun-facing edge. Keep the
    // existing direct-light and shadow passes responsible for hard detail.
    float sky = aFgFlag.w;
    float indoor = 1.0 - step(0.5, abs(aIds0.y - 1.0));
    float sun = max(0.0, dot(vNorm, uSunDir)) * (1.0 - indoor);
    float night = uWeatherFlags.z;
    float dusk = uWeatherFlags.y * (1.0 - night);
    vec3 shade = mix(vec3(0.67, 0.73, 0.86), vec3(0.72, 0.72, 0.84), indoor);
    vec3 openSky = mix(vec3(1.02, 1.06, 1.11), vec3(0.88, 0.97, 1.17), night);
    vec3 warm = mix(vec3(0.17, 0.085, -0.04), vec3(0.31, 0.10, -0.09), dusk);
    float key = sun * (1.0 - night) * (1.0 - 0.75 * uWeatherFlags.x);
    vec3 ramp = mix(shade, openSky + warm * key, sky);
    vLight = mix(ramp, vec3(1.0), smoothstep(0.0, 0.35, aTintEm.w));
  }
  vIds0 = aIds0;
  vIds1 = aIds1;
  vFgColor = aFgFlag.rgb;
  vLabelOrGlass = aLabelOrGlass;
  vec4 cp = uViewMat * wp;
  vLinearZ = cp.z;
  vShadowClip = uLightViewProj * wp;
  gl_Position = uViewProj * wp;
}
`

export const COMMON_GLSL_HELPERS = `
uniform bool uOrchardAccents;
float clamp01(float x) { return clamp(x, 0.0, 1.0); }
float smooth01(float x) { float t = clamp01(x); return t * t * (3.0 - 2.0 * t); }
float bandLimit(float p, float period) { return smooth01(1.6 - (3.2 * p) / max(1e-6, period)); }

float hash2i(int i, int j) {
  uint n = uint(i) * 1597334677u ^ uint(j) * 3812015801u;
  n = (n ^ (n >> 16u)) * 0x7feb352du;
  int sn = int(n ^ (n >> 15u));
  return float(sn) / 2147483648.0;
}

float hashInt01(int i) {
  uint n = uint(i) * 1597334677u ^ 0x9e3779b9u;
  n = (n ^ (n >> 16u)) * 0x7feb352du;
  return float(n ^ (n >> 15u)) / 4294967295.0;
}

float noise2(float x, float y) {
  float fi = floor(x);
  float fj = floor(y);
  int i = int(fi);
  int j = int(fj);
  float u = smooth01(x - fi);
  float v = smooth01(y - fj);
  return mix(
    mix(hash2i(i, j), hash2i(i + 1, j), u),
    mix(hash2i(i, j + 1), hash2i(i + 1, j + 1), u),
    v
  );
}

float areaPeriodic(float x, float width) {
  float whole = floor(x);
  return whole * width + min(width, x - whole);
}

float stripePeriodic(float x, float p, float width) {
  return (areaPeriodic(x + p * 0.5, width) - areaPeriodic(x - p * 0.5, width)) / max(1e-6, p);
}

float wetPuddleMask(float u, float v, float pixelM) {
  float o1 = noise2(u * 0.42 + 3.1, v * 0.42 - 1.7);
  float u2 = u * 0.8 - v * 0.6;
  float v2 = u * 0.6 + v * 0.8;
  float o2 = noise2(u2 * 0.95 + 11.3, v2 * 0.95 + 5.9) * bandLimit(pixelM, 1.1);
  float u3 = u * 0.6 + v * 0.8;
  float v3 = -u * 0.8 + v * 0.6;
  float o3 = noise2(u3 * 2.1 - 7.4, v3 * 2.1 + 13.2) * bandLimit(pixelM, 0.5);
  float fbm = o1 * 0.58 + o2 * 0.28 + o3 * 0.14;
  return smoothstep(0.04, 0.23, fbm);
}

vec3 perturbNormalTan(vec3 N, vec3 T, vec3 B, float bu, float bv) {
  if (bu == 0.0 && bv == 0.0) return N;
  vec3 pt = normalize(T - N * dot(T, N));
  vec3 pb = normalize(B - N * dot(B, N));
  return normalize(N - bu * pt - bv * pb);
}

vec3 celLighting(vec3 pN, vec3 L, float ambient, float keyGain, bool inside, float sunVis) {
  float ndotl = dot(pN, L);
  bool isCeil = inside && pN.y < -0.5;
  float up = clamp01(pN.y);
  float down = clamp01(-pN.y);
  float hemi;
  vec3 fillCol;
  if (inside) {
    if (isCeil) {
      hemi = 0.96;
      fillCol = vec3(1.0, 0.98, 0.94);
    } else {
      hemi = 0.88 + 0.12 * pN.y + 0.04 * down;
      fillCol = vec3(0.95 + 0.04 * down - 0.01 * up, 0.92 + 0.03 * down, 1.01 - 0.06 * down + 0.015 * up);
    }
  } else {
    hemi = 0.74 + 0.26 * pN.y + 0.08 * down;
    fillCol = vec3(0.92 - 0.015 * up + 0.085 * down, 0.89 + 0.005 * up + 0.045 * down, 1.03 + 0.03 * up - 0.11 * down);
  }
  float keyStep = isCeil ? 0.34 : 0.0;
  vec3 kCol = fillCol;
  bool directSun = false;
  if (ndotl > 0.50) {
    keyStep = 1.0; kCol = vec3(1.18, 1.08, 0.81); directSun = true;
  } else if (ndotl > 0.15) {
    keyStep = 0.78; kCol = vec3(1.17, 1.07, 0.82); directSun = true;
  } else if (ndotl > 0.0) {
    keyStep = 0.42; kCol = vec3(1.04, 1.03, 0.96); directSun = true;
  } else if (ndotl > -0.35) {
    keyStep = max(keyStep, 0.12);
  }
  float amb = ambient * hemi;
  float effStep = directSun ? keyStep * sunVis : keyStep;
  float keyTerm = (1.0 - ambient * 0.65) * effStep * keyGain * 0.54;
  return amb * fillCol + keyTerm * kCol;
}

float architecturalAo(vec3 w, float ny, bool canopyIntact) {
  if (!uOrchardAccents) return 1.0;
  float ao = 1.0;
  if (abs(ny) < 0.5 && w.y >= 0.0 && w.y < 0.22) {
    ao *= 0.88 + 0.12 * (w.y / 0.22);
  }
  if (ny > 0.5 && w.y < 0.2 && w.x > -10.0 && w.x < 35.0 && w.z > 3.55 && w.z < 4.05) {
    ao *= 0.78 + 0.22 * ((4.05 - w.z) / 0.50);
  }
  if (canopyIntact && w.x >= -8.1 && w.x <= -3.9 && w.y < 2.68 && w.z >= 1.9 && w.z <= 4.08) {
    float fx = smooth01(min(w.x + 8.1, -3.9 - w.x) / 0.35);
    float fz = smooth01((w.z - 1.9) / 0.35);
    float fy = smooth01((2.68 - w.y) / 0.35);
    ao *= 1.0 - 0.28 * fx * fz * fy;
  }
  if (w.z >= -7.4 && w.z <= -1.6 && w.y < 0.35) {
    float fs = smooth01((-1.6 - w.z) / 0.65);
    float fn = smooth01((w.z + 7.4) / 0.40);
    ao *= 1.0 - 0.22 * fs * fn;
  }
  return max(0.68, ao);
}

float verticalGrounding(float wy, float ny, bool inside, float yBot, float yTop) {
  if (!uOrchardAccents || abs(ny) >= 0.5) return 1.0;
  float g = 1.0;
  if (inside) {
    float floorY = yBot > -1e8 ? yBot : (wy < 2.5 ? 0.12 : 3.2);
    float ceilY = yTop < 1e8 ? yTop : (wy < 3.1 ? 3.0 : 6.2);
    if (wy >= floorY && wy - floorY < 0.32) g *= 0.86 + 0.14 * smooth01((wy - floorY) / 0.32);
    if (wy <= ceilY && ceilY - wy < 0.28) g *= 0.89 + 0.11 * smooth01((ceilY - wy) / 0.28);
  } else {
    if (wy >= 0.0 && wy < 0.45) g *= 0.84 + 0.16 * smooth01(wy / 0.45);
    if (yTop < 1e8 && wy <= yTop && yTop - wy < 0.35) g *= 0.87 + 0.13 * smooth01((yTop - wy) / 0.35);
  }
  return g;
}
`

export const OCCLUSION_AND_LIGHTS_GLSL = `
uniform sampler2D uShadowMap;
uniform int uShadowValid;
uniform vec3 uSunDir;
uniform mat4 uLightViewProj;

uniform sampler2D uWallTex;
uniform sampler2D uSectorTex;
uniform sampler2D uOccGridTex;
uniform sampler2D uOccIndexTex;
uniform vec4 uOccMeta; // gridMinX, gridMinZ, invCellSize, gridCols
uniform ivec2 uOccInfo; // gridRows, hasOcclusion
uniform vec4 uDoorBoxes[6]; // [x0,y0,z0,active] and [x1,y1,z1,0] pairs for up to 3 doors

uniform vec4 uLightPosRad[32];
uniform vec4 uLightColInt[32];
uniform vec4 uLightMeta[32]; // role (0=outside,1=inside,2=any), coneDown, 0, 0
uniform int uLightCount;

uniform vec4 uRoofs[40]; // 0..19: x0,z0,x1,topY; 20..39: z1
uniform int uRoofCount;
uniform vec4 uOpeningsA[12]; // x0, x1, z, roomId
uniform vec4 uOpeningsB[12]; // yBot, yTop, slide, broken
uniform int uOpeningCount;
uniform vec4 uWeatherVec; // trainHead, trackY, trackZ, spillOn
uniform vec3 uWeatherFlags; // isWet, isDusk, isNight

int occIdxAt(int k) {
  return int(texelFetch(uOccIndexTex, ivec2(k & 255, k >> 8), 0).r + 0.5);
}

float sampleSunShadowGl(vec3 w, vec3 n) {
  if (uShadowValid == 0) return 1.0;
  if (dot(n, uSunDir) <= 0.0) return 1.0;
  vec3 biased = w + n * 0.055 + uSunDir * 0.035;
  vec4 sc = uLightViewProj * vec4(biased, 1.0);
  vec3 ndc = sc.xyz / sc.w;
  vec2 uv = ndc.xy * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x >= 1.0 || uv.y < 0.0 || uv.y >= 1.0) return 1.0;
  float cmpZ = ndc.z * 0.5 + 0.5;
  float texel = 1.0 / 1024.0;
  float bias = 0.0022;
  vec2 taps[4];
  taps[0] = vec2(-0.85, -0.35);
  taps[1] = vec2(0.85, 0.35);
  taps[2] = vec2(-0.35, 0.85);
  taps[3] = vec2(0.35, -0.85);
  float lit = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 suv = uv + taps[i] * texel;
    if (suv.x < 0.0 || suv.x >= 1.0 || suv.y < 0.0 || suv.y >= 1.0) {
      lit += 1.0;
    } else {
      float sd = texture(uShadowMap, suv).r;
      if (cmpZ <= sd + bias) lit += 1.0;
    }
  }
  return lit * 0.25;
}

bool wallBetweenGl(vec3 p0, vec3 p1) {
  if (uOccInfo.y == 0) return false;
  vec3 d = p1 - p0;
  for (int di = 0; di < 3; di++) {
    vec4 d0 = uDoorBoxes[di * 2];
    if (d0.w < 0.5) continue;
    vec4 d1 = uDoorBoxes[di * 2 + 1];
    float tMin = 0.025;
    float tMax = 0.975;
    bool hit = true;
    for (int ax = 0; ax < 3; ax++) {
      float dv = ax == 0 ? d.x : (ax == 1 ? d.y : d.z);
      float p0v = ax == 0 ? p0.x : (ax == 1 ? p0.y : p0.z);
      float b0 = ax == 0 ? d0.x : (ax == 1 ? d0.y : d0.z);
      float b1 = ax == 0 ? d1.x : (ax == 1 ? d1.y : d1.z);
      if (abs(dv) < 1e-9) {
        if (p0v < b0 || p0v > b1) { hit = false; break; }
      } else {
        float inv = 1.0 / dv;
        float a = (b0 - p0v) * inv;
        float b = (b1 - p0v) * inv;
        float lo = min(a, b);
        float hi = max(a, b);
        tMin = max(tMin, lo);
        tMax = min(tMax, hi);
        if (tMin > tMax) { hit = false; break; }
      }
    }
    if (hit) return true;
  }

  int gridCols = int(uOccMeta.w + 0.5);
  int gridRows = uOccInfo.x;
  float rMinX = min(p0.x, p1.x);
  float rMaxX = max(p0.x, p1.x);
  float rMinZ = min(p0.z, p1.z);
  float rMaxZ = max(p0.z, p1.z);
  int c0 = max(0, int(floor((rMinX - uOccMeta.x) * uOccMeta.z)));
  int c1 = min(gridCols - 1, int(floor((rMaxX - uOccMeta.x) * uOccMeta.z)));
  int r0 = max(0, int(floor((rMinZ - uOccMeta.y) * uOccMeta.z)));
  int r1 = min(gridRows - 1, int(floor((rMaxZ - uOccMeta.y) * uOccMeta.z)));
  if (c1 < c0 || r1 < r0) return false;
  float yMin = min(p0.y, p1.y);
  float yMax = max(p0.y, p1.y);

  for (int r = r0; r <= r1; r++) {
    if (r - r0 > 6) break;
    for (int c = c0; c <= c1; c++) {
      if (c - c0 > 6) break;
      vec4 cellData = texelFetch(uOccGridTex, ivec2(c, r), 0);
      int start = int(cellData.x + 0.5);
      int end = int(cellData.y + 0.5);
      for (int k = start; k < end; k++) {
        if (k - start > 32) break;
        int wi = occIdxAt(k);
        vec4 w0 = texelFetch(uWallTex, ivec2(wi, 0), 0);
        vec4 w2 = texelFetch(uWallTex, ivec2(wi, 2), 0);
        if (yMax < w2.x + 0.01 || yMin > w2.y - 0.01) continue;
        float sx = w0.z - w0.x;
        float sz = w0.w - w0.y;
        float denom = d.x * sz - d.z * sx;
        if (abs(denom) < 1e-8) continue;
        float rx = w0.x - p0.x;
        float rz = w0.y - p0.z;
        float t = (rx * sz - rz * sx) / denom;
        if (t <= 0.02 || t >= 0.98) continue;
        float u = (rx * d.z - rz * d.x) / denom;
        if (u < -1e-4 || u > 1.0001) continue;
        float yAtT = p0.y + d.y * t;
        if (yAtT >= w2.x + 0.01 && yAtT <= w2.y - 0.01) return true;
      }
    }
  }
  return false;
}

float sampleSectorAoGl(vec3 w, vec3 n) {
  if (uOccInfo.y == 0) return 1.0;
  int gridCols = int(uOccMeta.w + 0.5);
  int gridRows = uOccInfo.x;
  int col = int(floor((w.x - uOccMeta.x) * uOccMeta.z));
  int row = int(floor((w.z - uOccMeta.y) * uOccMeta.z));
  if (col < 0 || col >= gridCols || row < 0 || row >= gridRows) return 1.0;

  vec4 cTop = texelFetch(uOccGridTex, ivec2(col, row), 0);
  int wStart = int(cTop.z + 0.5);
  int wEnd = int(cTop.w + 0.5);

  float minPosX = 1.0, minNegX = 1.0, minPosZ = 1.0, minNegZ = 1.0, diagOpen = 1.0;
  for (int k = wStart; k < wEnd; k++) {
    if (k - wStart > 32) break;
    int wi = occIdxAt(k);
    vec4 w0 = texelFetch(uWallTex, ivec2(wi, 0), 0);
    vec4 w1 = texelFetch(uWallTex, ivec2(wi, 1), 0);
    vec4 w2 = texelFetch(uWallTex, ivec2(wi, 2), 0);
    if (w.y < w2.x - 0.05 || w.y > w2.y + 0.05) continue;
    float d = (w.x - w0.x) * w1.x + (w.z - w0.y) * w1.y;
    if (d < -0.02 || d > 0.85) continue;
    float t = (w.x - w0.x) * w1.z + (w.z - w0.y) * w1.w;
    if (t < -0.05 || t > w2.z + 0.05) continue;
    if (d < 0.06 && n.x * w1.x + n.z * w1.y > 0.7) continue;
    float reach = exp(-max(0.0, d) / 0.28);
    float wt = n.y > 0.5 ? 0.26 : (n.y >= -0.5 ? 0.22 : 0.14);
    float fac = 1.0 - wt * reach;
    if (w1.x > 0.7) minPosX = min(minPosX, fac);
    else if (w1.x < -0.7) minNegX = min(minNegX, fac);
    else if (w1.y > 0.7) minPosZ = min(minPosZ, fac);
    else if (w1.y < -0.7) minNegZ = min(minNegZ, fac);
    else diagOpen *= fac;
  }

  float open = minPosX * minNegX * minPosZ * minNegZ * diagOpen;
  if (abs(n.y) <= 0.5) {
    float px = w.x + n.x * 0.02;
    float pz = w.z + n.z * 0.02;
    vec4 cBot = texelFetch(uOccGridTex, ivec2(col, row + gridRows), 0);
    int sStart = int(cBot.x + 0.5);
    int sEnd = int(cBot.y + 0.5);
    for (int k = sStart; k < sEnd; k++) {
      if (k - sStart > 16) break;
      int si = occIdxAt(k);
      vec4 s0 = texelFetch(uSectorTex, ivec2(si, 0), 0);
      vec4 s1 = texelFetch(uSectorTex, ivec2(si, 1), 0);
      if (px >= s0.x - 1e-3 && px <= s0.z + 1e-3 && pz >= s0.y - 1e-3 && pz <= s0.w + 1e-3 && w.y >= s1.x - 0.02 && w.y <= s1.y + 0.02) {
        open *= 1.0 - 0.16 * exp(-max(0.0, w.y - s1.x) / 0.35);
        open *= 1.0 - 0.16 * exp(-max(0.0, s1.y - w.y) / 0.35);
        break;
      }
    }
  }
  return max(0.62, open);
}

vec3 evalSceneLightsGl(vec3 w, vec3 n, bool isInside, bool checkOcc) {
  vec3 acc = vec3(0.0);
  vec3 sw = checkOcc ? w + n * 0.03 : w;
  for (int i = 0; i < 32; i++) {
    if (i >= uLightCount) break;
    vec4 pr = uLightPosRad[i];
    vec4 ci = uLightColInt[i];
    if (ci.a <= 0.02) continue;
    int role = int(uLightMeta[i].x + 0.5);
    if (role == 0 && isInside) continue;
    if (role == 1 && !isInside) continue;
    vec3 delta = pr.xyz - w;
    float rad = pr.w;
    if (abs(delta.x) >= rad || abs(delta.y) >= rad || abs(delta.z) >= rad) continue;
    float d2 = dot(delta, delta);
    if (d2 >= rad * rad) continue;
    if (d2 < 1e-8) {
      acc += ci.rgb * ci.a;
      continue;
    }
    if (checkOcc && wallBetweenGl(sw, pr.xyz)) continue;
    float d = sqrt(d2);
    float invD = 1.0 / d;
    float fall = 1.0 - d / rad;
    float atten = fall * fall;
    float ndotl = dot(n, delta) * invD;
    float diff = 0.28 + 0.72 * max(0.0, ndotl);
    float coneDown = uLightMeta[i].y;
    float cone = 1.0;
    if (coneDown > 0.0) {
      float down = delta.y * invD;
      cone = clamp((down + (1.0 - coneDown)) / (1.35 - 0.5 * coneDown), 0.06, 1.0);
    }
    float rawGain = atten * diff * cone * ci.a;
    float gain = floor(rawGain / 0.035 + 0.5) * 0.035 * 0.24 + rawGain * 0.76;
    acc += ci.rgb * gain;
  }
  return clamp(acc, 0.0, 255.0);
}

vec3 evalCastSceneLightsGl(vec3 w, vec3 n, vec3 viewDir, bool isInside, bool checkOcc, float specStrength, out vec3 outSpec) {
  vec3 diffAcc = vec3(0.0);
  vec3 specAcc = vec3(0.0);
  vec3 sw = checkOcc ? w + n * 0.03 : w;
  for (int i = 0; i < 32; i++) {
    if (i >= uLightCount) break;
    vec4 pr = uLightPosRad[i];
    vec4 ci = uLightColInt[i];
    if (ci.a <= 0.02) continue;
    int role = int(uLightMeta[i].x + 0.5);
    if (role == 0 && isInside) continue;
    if (role == 1 && !isInside) continue;
    vec3 delta = pr.xyz - w;
    float rad = pr.w;
    if (abs(delta.x) >= rad || abs(delta.y) >= rad || abs(delta.z) >= rad) continue;
    float d2 = dot(delta, delta);
    if (d2 >= rad * rad) continue;
    if (d2 < 1e-8) {
      diffAcc += ci.rgb * ci.a;
      continue;
    }
    float d = sqrt(d2);
    float invD = 1.0 / d;
    vec3 L = delta * invD;
    float fall = 1.0 - d / rad;
    float atten = fall * fall;
    float ndotl = dot(n, L);
    if (ndotl <= -0.12) continue;
    if (checkOcc && wallBetweenGl(sw, pr.xyz)) continue;
    float diff = (ndotl + 0.12) / 1.12;
    float coneDown = uLightMeta[i].y;
    float cone = 1.0;
    if (coneDown > 0.0) {
      cone = clamp((L.y + (1.0 - coneDown)) / (1.35 - 0.5 * coneDown), 0.06, 1.0);
    }
    float gain = atten * cone * ci.a;
    diffAcc += ci.rgb * (gain * diff);
    if (specStrength > 0.0 && ndotl > 0.0) {
      vec3 H = normalize(L + viewDir);
      float sp = pow(max(0.0, dot(n, H)), 18.0) * gain * specStrength;
      specAcc += ci.rgb * sp;
    }
  }
  outSpec = clamp(specAcc, 0.0, 255.0);
  return clamp(diffAcc, 0.0, 255.0);
}

float evalCover(float x, float z) {
  float h = 0.0;
  for (int i = 0; i < 20; i++) {
    if (i >= uRoofCount) break;
    vec4 rA = uRoofs[i];
    float z1 = uRoofs[20 + i].x;
    if (x >= rA.x && z >= rA.y && x <= rA.z && z <= z1) h = max(h, rA.w);
  }
  return h;
}

bool evalTrainShadow(vec3 p) {
  if (uSunDir.y <= 0.05) return false;
  float d = (uWeatherVec.z - p.z) / uSunDir.z;
  if (d <= 0.0) return false;
  float along = p.x + d * uSunDir.x - uWeatherVec.x;
  float h = p.y + d * uSunDir.y - uWeatherVec.y;
  return h > 0.54 && h < 3.55 && along >= -20.0 && along <= 0.0;
}

vec3 evalPointTerm(vec3 p, int wRole) {
  if (!uOrchardAccents) return vec3(wRole == 0 && uWeatherFlags.x > 0.5 ? 0.79 : 1.0, 0.0, 0.0);
  float strength = 1.0, warm = 0.0, cool = 0.0;
  bool night = uWeatherFlags.z > 0.5;
  bool dusk = uWeatherFlags.y > 0.5;
  bool wet = uWeatherFlags.x > 0.5;
  bool darkSky = dusk || night;
  bool spillOn = uWeatherVec.w > 0.5;
  if (wRole == 3) {
    float d = p.x - uWeatherVec.x;
    if (d > 0.0 && d < 8.0 && abs(p.z - uWeatherVec.z) < 1.0 + d * 0.17) {
      warm = (1.0 - d / 8.0) * (night ? 175.0 : (dusk ? 144.0 : 62.0));
    }
  } else if (wRole == 0) {
    float roof = evalCover(p.x, p.z);
    if (roof > p.y + 0.05) strength *= wet ? 0.94 : 0.82;
    if (evalTrainShadow(p)) strength *= wet ? 0.92 : 0.65;
    if (spillOn && p.z > -1.2 && p.z < 4.5 && p.y < 0.3) {
      float amt = 0.0;
      for (int i = 0; i < 12; i++) {
        if (i >= uOpeningCount) break;
        vec4 oa = uOpeningsA[i];
        vec4 ob = uOpeningsB[i];
        float d = oa.z - p.z;
        if (d < 0.0 || d > 2.8 || p.x < oa.x - 0.6 || p.x > oa.y + 0.6 || ob.x > 2.0) continue;
        bool open = ob.w > 0.5 || (ob.z > -100.0 && p.x >= oa.x && p.x < oa.x + ob.z);
        float side = max(0.0, max(oa.x - p.x, p.x - oa.y));
        amt += clamp01(1.0 - d / 2.8) * clamp01(1.0 - side / 0.6) * (open ? 1.0 : 0.28);
      }
      warm += amt * (night ? 132.0 : (dusk ? 108.0 : (wet ? 69.0 : 39.0)));
    }
    if ((darkSky || wet) && p.x > 9.0 && p.x < 16.0 && p.y < 3.5) {
      float dx = p.x - 12.75;
      float dz = p.z + 1.9;
      float fall = dx * dx * 0.22 + dz * dz * (wet ? 0.081 : 0.21);
      warm += clamp01(1.0 - fall) * (night ? 160.0 : (wet ? 93.0 : 136.0));
    }
    if (wet && roof <= p.y + 0.05) {
      strength *= 0.79;
      float ripple = sin(p.x * 1.63 + sin(p.z * 3.2)) + 0.45 * sin(p.z * 5.8);
      cool = clamp01(ripple - 0.3) * 57.0;
    }
  } else if (wRole == 1) {
    for (int i = 0; i < 12; i++) {
      if (i >= uOpeningCount) break;
      vec4 oa = uOpeningsA[i];
      if (abs(uSunDir.z) < 1e-4) continue;
      float d = (oa.z - p.z) / uSunDir.z;
      float ux = p.x + d * uSunDir.x;
      float hy = p.y + d * uSunDir.y;
      vec4 ob = uOpeningsB[i];
      if (d < 0.0 || ux < oa.x || ux > oa.y || hy < ob.x || hy > ob.y) continue;
      float ex = smooth01(min(ux - oa.x, oa.y - ux) / 0.16);
      float ey = smooth01(min(hy - ob.x, ob.y - hy) / 0.16);
      float edge = ex * ey;
      if (!evalTrainShadow(p)) warm += (wet ? 12.0 : (night ? 8.0 : 50.0)) * (ob.w > 0.5 ? 1.0 : 0.77) * edge;
      else strength *= 1.0 - 0.19 * edge;
      break;
    }
    if (spillOn) {
      float dx = p.x - (-8.0 + 3.0 * floor((p.x + 8.0) / 3.0 + 0.5));
      float dz = p.z - 8.8;
      warm += clamp01(1.0 - dx * dx * 0.22 - dz * dz * 0.14) * (night ? 84.0 : (dusk ? 56.0 : 16.0));
    }
  } else if (wRole == 2) {
    if (evalTrainShadow(p)) strength *= 0.76;
  }
  return vec3(strength, warm, cool);
}
`

export const ENV_OPAQUE_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

in vec3 vWorldPos;
in vec3 vNorm;
in vec3 vTan;
in vec3 vBitan;
in vec4 vUvSpanOp;
in vec3 vLight;
in vec4 vTintEm;
in vec4 vIds0;
in vec4 vIds1;
in vec3 vFgColor;
in vec4 vLabelOrGlass;
in float vLinearZ;
in vec4 vShadowClip;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outMeta;

uniform vec3 uCamEye;
uniform vec3 uCamFwd;
uniform float uCamF;
uniform int uOrtho;
uniform float uAmbient;
uniform float uKeyGain;
uniform float uHaze;
uniform vec3 uBgColor;
uniform float uTexScale;
uniform float uRelief;
uniform int uRgbSigns;
uniform int uCanopyIntact;
uniform int uDebugMode; // 0=hybrid, 1=splats, 2=surfaces, 3=material, 4=depth, 5=normal
uniform int uUseAtlas;

uniform sampler2DArray uSurfaceAtlas;
uniform sampler2DArray uSignAtlas;
uniform sampler2D uLabelAtlas;
uniform vec4 uMatTuneA[12]; // tintStrength, detailContrast, lodBias, bumpStrength
uniform vec4 uMatTuneB[12]; // bumpCutoffMm, nominalMm, roughnessBase, meanLum
uniform vec3 uMatMeanRgb[12];
uniform float uCropScale;

${COMMON_GLSL_HELPERS}
${OCCLUSION_AND_LIGHTS_GLSL}

vec3 proceduralField(int mat, float x, float y, float p) {
  float cloud = noise2(x * 1.3 + 7.0, y * 1.1 - 3.0) * bandLimit(p, 1.4);
  if (mat == 0) {
    float course = y / 0.14;
    int row = int(floor(course));
    float mortarY = stripePeriodic(course, p / 0.14, 0.16);
    float head = (x + float(row & 1) * 0.22) / 0.44;
    float mortarX = stripePeriodic(head, p / 0.44, 0.08);
    float mortar = clamp01(mortarY + mortarX * (1.0 - mortarY));
    float tone = hash2i(int(floor(head)), row) * 0.22;
    return vec3((0.14 * (1.0 - mortar) - 0.34 * mortar + tone) * bandLimit(p, 0.22), mortar, cloud);
  }
  if (mat == 1) {
    float sx = stripePeriodic(x / 1.4, p / 1.4, 0.03);
    float sy = stripePeriodic(y / 1.4, p / 1.4, 0.03);
    float joint = clamp01(sx + sy);
    float grit = noise2(x * 7.5, y * 7.5) * bandLimit(p, 0.25);
    return vec3(-0.25 * joint * bandLimit(p, 1.4) + 0.1 * grit + 0.06 * cloud, 0.0, cloud);
  }
  if (mat == 2) {
    float grit = noise2(x * 11.0, y * 11.0) * bandLimit(p, 0.18);
    float patchN = noise2(x * 1.8, y * 1.8) * bandLimit(p, 1.2);
    return vec3(0.16 * grit + 0.1 * patchN, 0.0, cloud);
  }
  if (mat == 4) {
    float gx = stripePeriodic(x / 0.36, p / 0.36, 0.07);
    float gy = stripePeriodic(y / 0.36, p / 0.36, 0.07);
    float grout = clamp01(gx + gy);
    float chk = ((int(floor(x / 0.36)) + int(floor(y / 0.36))) & 1) != 0 ? 0.05 : -0.05;
    return vec3((-0.28 * grout + chk) * bandLimit(p, 0.36) + 0.03 * cloud, grout * 0.65, cloud);
  }
  if (mat == 5 || mat == 6) {
    float plank = stripePeriodic(y / 0.18, p / 0.18, 0.08);
    float grain = noise2(x * 2.5, y * 18.0) * bandLimit(p, 0.14);
    float vp = hash2i(int(floor(x / 1.2)), int(floor(y / 0.18))) * 0.14;
    return vec3((-0.26 * plank + 0.14 * grain + vp) * bandLimit(p, 0.24), 0.0, cloud);
  }
  if (mat == 9) return vec3(0.22 * sin((y / 0.08) * 6.2831853) * bandLimit(p, 0.08) + 0.05 * cloud, 0.0, cloud);
  if (mat == 8) return vec3(-0.18 * stripePeriodic(y / 1.1, p / 1.1, 0.04) * bandLimit(p, 1.1) + 0.06 * cloud, 0.0, cloud);
  if (mat == 10) return vec3((sin(x * 40.0) + sin(y * 40.0)) * 0.08 * bandLimit(p, 0.15) + 0.06 * cloud, 0.0, cloud);
  if (mat == 7) return vec3(0.03 * cloud, 0.0, cloud);
  if (mat == 3) return vec3(0.055 * cloud, 0.0, cloud);
  if (mat == 12) return vec3((sin(x * 55.0) + sin(y * 55.0)) * 0.035 * bandLimit(p, 0.12) + 0.025 * cloud, 0.0, cloud);
  return vec3(0.07 * cloud, 0.0, cloud);
}

void sampleProceduralMat(int mat, vec3 tint255, float uIn, float vIn, float pixelM, float ny, int cond, out vec3 outRgb, out vec2 outBump, out float outRough) {
  float scale = max(0.1, uTexScale);
  float x = uIn / scale;
  float y = vIn / scale;
  float p = max(0.001, pixelM / scale);
  vec3 fld = proceduralField(mat, x, y, p);
  float relief = fld.x;
  float mortar = fld.y;
  float cloud = fld.z;

  vec3 col = tint255;
  if (mortar > 0.0) {
    float k = (mat == 0 ? 0.35 : 0.28) * mortar;
    col = mix(col, vec3(158.0, 148.0, 136.0), k);
  }
  float gain = 1.0 + relief * uRelief;
  float lift = (mat == 7 ? 6.0 : 18.0) * relief * uRelief;
  if (cond == 1 || cond == 0) {
    float wear = clamp01(0.45 + 0.4 * cloud);
    gain *= 1.0 - 0.09 * wear;
    lift += (cond == 1 ? 16.0 : 9.0) * wear;
  } else if (cond == 3) {
    gain *= 0.84;
    lift += 8.0 * max(0.0, ny);
  }
  outRgb = clamp(col * gain + lift, 0.0, 255.0);

  outBump = vec2(0.0);
  float bGain = 0.4; float bCut = 0.25;
  if (mat == 0) { bGain = 2.2; bCut = 0.28; }
  else if (mat == 1) { bGain = 1.4; bCut = 0.45; }
  else if (mat == 2) { bGain = 1.1; bCut = 0.18; }
  else if (mat == 3) { bGain = 0.35; bCut = 0.25; }
  else if (mat == 4) { bGain = 2.0; bCut = 0.36; }
  else if (mat == 5 || mat == 6) { bGain = 1.6; bCut = 0.24; }
  else if (mat == 7) { bGain = 0.15; bCut = 0.3; }
  else if (mat == 8) { bGain = 1.5; bCut = 0.35; }
  else if (mat == 9) { bGain = 2.4; bCut = 0.08; }
  else if (mat == 10) { bGain = 0.9; bCut = 0.14; }
  else if (mat == 11) { bGain = 0.1; bCut = 0.3; }
  float bFade = bandLimit(p, bCut);
  if (uRelief > 0.0 && bFade > 0.001) {
    float stepD = max(0.008, p * 0.65);
    float hx0 = proceduralField(mat, x - stepD, y, p).x;
    float hx1 = proceduralField(mat, x + stepD, y, p).x;
    float hy0 = proceduralField(mat, x, y - stepD, p).x;
    float hy1 = proceduralField(mat, x, y + stepD, p).x;
    float bk = 0.5 * bGain * uRelief * bFade;
    outBump = clamp(vec2((hx1 - hx0) * bk, (hy1 - hy0) * bk), -0.85, 0.85);
  }

  float rBase = 0.76;
  if (mat == 0) rBase = 0.88;
  else if (mat == 1) rBase = 0.85;
  else if (mat == 3) rBase = 0.90;
  else if (mat == 2) rBase = 0.78;
  else if (mat == 4) rBase = 0.42;
  else if (mat == 7) rBase = 0.72;
  else if (mat == 5 || mat == 6) rBase = 0.68;
  else if (mat == 8 || mat == 9) rBase = 0.38;
  else if (mat == 10 || mat == 12) rBase = 0.86;
  else if (mat == 11) rBase = 0.08;
  float rough = clamp(rBase + mortar * 0.08 - relief * 0.07 + cloud * 0.03, 0.04, 0.98);
  if (cond == 1) rough = clamp(rough - 0.04 * clamp01(0.45 + 0.4 * cloud), 0.04, 0.98);
  else if (cond == 2) rough = clamp(rough - 0.03, 0.04, 0.98);
  if (cond == 3) {
    float df = (mat == 8 || mat == 9) ? 0.62 : (mat == 4 ? 0.76 : 0.46);
    float damp = clamp(rough * df, 0.18, 0.48);
    if (ny > 0.7) {
      float pm = wetPuddleMask(uIn, vIn, pixelM);
      float up = smooth01((ny - 0.7) / 0.15);
      rough = mix(damp, 0.08, pm * up);
    } else {
      rough = clamp(rough * 0.72, 0.18, 0.85);
    }
  }
  outRough = rough;
}

void sampleAtlasMat(int mat, vec3 tint255, float uIn, float vIn, float pixelM, float ny, int cond, out vec3 outRgb, out vec2 outBump, out float outRough) {
  vec4 tA = uMatTuneA[mat];
  vec4 tB = uMatTuneB[mat];
  vec3 mRgb = uMatMeanRgb[mat];
  float scale = max(0.1, uTexScale);
  float strength = max(0.0, uRelief);
  float repeatMm = tB.y * uCropScale;
  float xMm = (uIn * 1000.0) / scale;
  float yMm = (vIn * 1000.0) / scale;
  float pixelMm = max(0.5, (pixelM * 1000.0) / scale);
  vec2 uv = vec2(xMm / repeatMm, yMm / repeatMm);
  float lod = clamp(log2((pixelMm * 256.0) / repeatMm) + tA.z, 0.0, 6.0);

  vec4 tex = textureLod(uSurfaceAtlas, vec3(uv, float(mat)), lod) * vec4(255.0, 255.0, 255.0, 1.0);
  float distAtten = bandLimit(pixelMm, repeatMm * 0.75);
  float detailMix = min(1.5, tA.y * strength) * (0.25 + 0.75 * distAtten);
  vec3 trCol = mRgb + (tex.rgb - mRgb) * detailMix;

  vec3 ratio = clamp(tint255 / max(vec3(16.0), mRgb), 0.06, 2.8);
  float effTint = tA.x;
  float mortarMask = 0.0;
  if (mat == 0) {
    float chroma = max(trCol.r, max(trCol.g, trCol.b)) - min(trCol.r, min(trCol.g, trCol.b));
    mortarMask = smooth01((44.0 - chroma) / 16.0);
    effTint *= 1.0 - 0.88 * mortarMask;
    if (mortarMask > 0.01) {
      float lum = dot(trCol, vec3(0.2126, 0.7152, 0.0722));
      trCol = mix(trCol, vec3(lum * 1.09, lum * 1.04, lum * 0.97), 0.52 * mortarMask);
    }
  } else if (mat == 4) {
    float lum = dot(trCol, vec3(0.2126, 0.7152, 0.0722));
    effTint *= 1.0 - 0.85 * smooth01((168.0 - lum) / 36.0);
  }

  vec3 col = mix(trCol, trCol * ratio, effTint);

  if (mat == 0) {
    float bFace = 1.0 - mortarMask;
    if (bFace > 0.01) {
      float bn = noise2(xMm / 2200.0 + 4.3, yMm / 1800.0 - 2.1) * bandLimit(pixelMm, 2200.0);
      float ws = bn * 0.085 * bFace;
      col.r *= 1.0 + ws; col.g *= 1.0 + ws * 0.35; col.b *= 1.0 - ws * 0.65;
      float dFade = bandLimit(pixelMm, 340.0) * bFace;
      if (dFade > 0.005) {
        float dx = noise2(xMm / 260.0 + 9.7, yMm / 2200.0 + 3.1);
        float dm = noise2(xMm / 720.0 - 4.1, yMm / 1300.0 + 8.3);
        float cp = mod(mod(vIn, 3.2) + 3.2, 3.2);
        float ub = clamp01(0.45 + 0.55 * smooth01(cp / 2.8));
        float darkD = clamp01((dx - 0.12) / 0.48) * ub * dFade;
        float effl = clamp01((-dx - 0.18) / 0.45) * clamp01(dm + 0.35) * ub * dFade;
        col.r = col.r * (1.0 - 0.10 * darkD - 0.04 * effl) + 19.8 * effl;
        col.g = col.g * (1.0 - 0.11 * darkD - 0.04 * effl) + 19.4 * effl;
        col.b = col.b * (1.0 - 0.12 * darkD - 0.04 * effl) + 18.4 * effl;
      }
    }
  } else if (mat == 1) {
    float pn = noise2(xMm / 1900.0 - 2.3, yMm / 1900.0 + 5.1) * bandLimit(pixelMm, 900.0);
    float cg = ny > 0.7 ? smooth01((0.72 - abs(vIn + 1.0)) / 0.72) * clamp01(0.65 + 0.35 * noise2(xMm / 900.0, yMm / 900.0)) * bandLimit(pixelMm, 1200.0) : 0.0;
    float grime = 1.0 - 0.03 * clamp01(pn + 0.35) - 0.08 * cg;
    float pb = ny > 0.7 ? exp(-pow((vIn - 1.7) / 1.1, 2.0)) * clamp01(0.55 + 0.45 * noise2(xMm / 2600.0 + 3.7, yMm / 1900.0 - 1.4)) * bandLimit(pixelMm, 1400.0) : 0.0;
    col = col * grime * (1.0 + 0.04 * pb) + vec3(4.0, 4.0, 3.0) * pb;
  } else if (mat == 2) {
    float wt = ny > 0.7 ? pow(0.5 + 0.5 * sin((vIn + 1.8) * 3.9), 2.0) * clamp01(0.65 + 0.35 * noise2(xMm / 4500.0, yMm / 2400.0)) * bandLimit(pixelMm, 600.0) : 0.0;
    float tarMask = 0.0;
    float tFade = bandLimit(pixelMm, 95.0);
    if (tFade > 0.005) {
      float wu = uIn + 0.55 * noise2(uIn * 0.35 + 2.1, vIn * 0.35 - 1.3);
      float wv = vIn + 0.55 * noise2(uIn * 0.35 - 5.7, vIn * 0.35 + 4.8);
      float du = abs(mod(wu / 4.2, 1.0) - 0.5) * 4.2;
      float dv = abs(mod(wv / 3.4, 1.0) - 0.5) * 3.4;
      float sw = max(0.016, pixelM * 1.4);
      float sl = max(smooth01((sw - du) / (sw * 0.55)), smooth01((sw - dv) / (sw * 0.55)));
      float sg = smooth01((noise2(uIn * 0.55 - 3.2, vIn * 0.55 + 7.1) - 0.05) / 0.3);
      tarMask = sl * sg * tFade;
    }
    col *= 1.0 - 0.10 * wt - 0.18 * tarMask;
  } else if (mat == 5 || mat == 6) {
    float wf = bandLimit(pixelMm, 420.0);
    if (wf > 0.005) {
      int pr = int(floor(yMm / 240.0));
      int ps = int(floor((xMm + float(pr & 1) * 900.0) / 1800.0));
      float ph = hash2i(ps, pr);
      float gn = noise2(xMm / 3400.0 + 6.1, yMm / 2600.0 - 3.9);
      float ts = (ph * 0.55 + gn * 0.45) * wf;
      float ls = (hash2i(ps + 17, pr - 9) * 0.45 + gn * 0.55) * wf;
      col.r *= 1.0 + 0.075 * ls + 0.05 * ts;
      col.g *= 1.0 + 0.07 * ls + 0.015 * ts;
      col.b *= 1.0 + 0.06 * ls - 0.055 * ts;
    }
  }

  float cloud = noise2(xMm / 2100.0 + 17.0, yMm / 2400.0) * bandLimit(pixelMm, 2600.0);
  if (mat != 7 && mat != 3) col *= 1.0 + 0.025 * (cloud - 0.5);
  if (cond == 1 || cond == 0) {
    float wear = clamp01(0.45 + 0.4 * (cloud - 0.5));
    float wd = mat == 7 ? 0.02 : (cond == 1 ? 0.09 : 0.045);
    float wl = mat == 7 ? 1.5 : (cond == 1 ? 9.0 : 4.5);
    col = col * (1.0 - wd * wear) + wl * wear;
  } else if (cond == 3) {
    float wetLift = 8.0 * pow(max(0.0, ny), 3.0);
    col = col * vec3(0.78, 0.80, 0.84) + wetLift * vec3(0.88, 0.94, 1.05);
  }
  outRgb = clamp(col, 0.0, 255.0);

  outBump = vec2(0.0);
  float bFade = bandLimit(pixelMm, tB.x);
  if (strength > 0.0 && tA.w > 0.0 && bFade > 0.001) {
    float bLod = clamp(log2((pixelMm * 256.0) / repeatMm) + 0.25, 0.0, 6.0);
    float bStep = exp2(floor(bLod)) / 256.0;
    float lX1 = textureLod(uSurfaceAtlas, vec3(uv + vec2(bStep, 0.0), float(mat)), bLod).a;
    float lX0 = textureLod(uSurfaceAtlas, vec3(uv - vec2(bStep, 0.0), float(mat)), bLod).a;
    float lY1 = textureLod(uSurfaceAtlas, vec3(uv + vec2(0.0, bStep), float(mat)), bLod).a;
    float lY0 = textureLod(uSurfaceAtlas, vec3(uv - vec2(0.0, bStep), float(mat)), bLod).a;
    float gain = tA.w * strength * bFade;
    outBump = clamp(vec2((lX1 - lX0) * 0.5 * gain, (lY1 - lY0) * 0.5 * gain), -0.85, 0.85);
  }

  if (mat == 11) {
    outRough = 0.08;
    return;
  }
  float lumDelta = (tex.a - tB.w) * distAtten;
  float rough = tB.z + (mat == 0 ? abs(lumDelta) * 0.18 : -lumDelta * 0.22) + cloud * 0.035;
  if (cond == 1) rough -= 0.04 * clamp01(0.45 + 0.4 * cloud);
  else if (cond == 2) rough -= 0.03;
  rough = clamp(rough, 0.04, 0.98);
  if (cond == 3) {
    float df = (mat == 8 || mat == 9) ? 0.62 : (mat == 4 ? 0.72 : ((mat == 5 || mat == 6) ? 0.46 : 0.41));
    float damp = clamp(rough * df, 0.18, 0.44);
    if (ny > 0.7) {
      float pm = wetPuddleMask(uIn, vIn, pixelM);
      float up = smooth01((ny - 0.7) / 0.15);
      rough = mix(damp, 0.08, pm * up);
    } else {
      rough = clamp(rough * 0.70, 0.18, 0.82);
    }
  }
  outRough = rough;
}

vec3 studioSpecularGl(int mat, vec3 pN, vec3 V, float keyGain, float mul, bool wet, bool dusk, float roughness, float sunVis) {
  float z = abs(pN.z);
  float h = clamp01(-0.272 * pN.x + 0.385 * pN.y + 0.882 * z);
  float h8 = pow(h, 8.0);
  float h32 = h8 * h8 * h8 * h8;
  float side = clamp01(0.89 * pN.x + 0.18 * pN.y + 0.417 * z);
  float side8 = pow(side, 8.0);
  float ndotv = clamp01(dot(pN, V));
  float fresnel = pow(1.0 - ndotv, 3.0);
  vec3 H = normalize(uSunDir + V);
  float ndoth = clamp01(dot(pN, H));
  float ndotl = dot(pN, uSunDir);
  float keyVis = (ndotl > -0.05 ? clamp01((ndotl + 0.05) * 4.0) : 0.0) * clamp01(keyGain / 1.35) * (dusk ? 0.55 : 1.0) * mul;
  float sunKeyVis = keyVis * sunVis;
  float fillVis = (dusk ? 0.45 : 1.0) * mul;

  if (mat == 8) {
    float sun = pow(ndoth, 28.0) * 34.0 * sunKeyVis;
    float box = (14.0 * h8 + 32.0 * h32) * keyVis;
    float rim = (12.0 * side8 + 18.0 * fresnel) * fillVis;
    return vec3(sun + box + rim * 0.86, sun * 0.98 + box * 0.99 + rim * 0.94, sun * 0.94 + box * 0.97 + rim * 1.06);
  }
  if (mat == 9) {
    float sun = pow(ndoth, 24.0) * 32.0 * sunKeyVis;
    float box = (18.0 * h8 + 30.0 * h32) * keyVis;
    float rim = (11.0 * side8 + 15.0 * fresnel) * fillVis;
    return vec3(sun + box + rim * 0.88, sun * 0.98 + box * 0.99 + rim * 0.95, sun * 0.95 + box * 0.98 + rim * 1.05);
  }
  if (mat == 4) {
    float sun = pow(ndoth, 36.0) * 24.0 * sunKeyVis;
    float box = (10.0 * h8 + 22.0 * h32) * keyVis;
    float rim = (6.0 * side8 + 10.0 * fresnel) * fillVis;
    return vec3(sun + box + rim * 0.90, sun + box + rim * 0.96, sun * 0.98 + box + rim * 1.04);
  }
  if (mat == 5) {
    float sun = pow(ndoth, 20.0) * 14.0 * sunKeyVis;
    float box = (7.0 * h8 + 14.0 * h32) * keyVis;
    float rim = (5.0 * side8 + 6.0 * fresnel) * fillVis;
    return vec3(sun + box + rim * 0.92, sun * 0.96 + box * 0.96 + rim * 0.96, sun * 0.90 + box * 0.92 + rim * 1.02);
  }
  if (mat == 6) {
    float box = 4.0 * h8 * keyVis;
    float rim = 3.0 * side8 * fillVis;
    return vec3(box + rim * 0.92, box * 0.96 + rim * 0.96, box * 0.92 + rim * 1.02);
  }
  if (mat == 11) {
    float sun = pow(ndoth, 48.0) * 90.0 * sunKeyVis;
    float box = (18.0 * h8 + 44.0 * h32) * keyVis;
    float rim = (14.0 * side8 + 24.0 * fresnel) * fillVis;
    return vec3(sun + box + rim * 0.88, sun + box + rim * 0.96, sun * 1.02 + box * 1.02 + rim * 1.08);
  }
  if (wet && (mat == 2 || mat == 1 || mat == 0 || roughness < 0.24)) {
    float gloss = clamp01((0.24 - roughness) / 0.16);
    float wSpec = pow(ndoth, 28.0 + 72.0 * gloss) * (14.0 + 34.0 * gloss) * sunKeyVis +
      (4.0 * h8 + (12.0 + 14.0 * gloss) * h32) * 0.5 * fillVis +
      (4.0 * side8 + (8.0 + 10.0 * gloss) * fresnel) * fillVis;
    return wSpec * vec3(0.90, 0.95, 1.04);
  }
  if (mat == 0 || mat == 1 || mat == 2) {
    float rim = (mat == 0 ? 2.5 : 2.0) * side8 * fillVis * clamp01(1.15 - roughness * 0.25);
    return rim * vec3(0.88, 0.95, 1.04);
  }
  if (mat == 12) {
    float sheen = 10.0 * pow(1.0 - ndotv, 2.0) * fillVis;
    return sheen * vec3(0.94, 0.97, 1.03);
  }
  return vec3(0.0);
}

vec3 shadeMechanicalGl(int mat, vec3 tr255, float emissive, vec3 N, vec3 w, float pixelM, vec3 V, bool inside, bool dusk, float ao, float sunVis, float ptStr, float ptW, float ptC, vec3 slCol) {
  float ndotv = max(0.0, dot(N, V));
  if (mat == 19) {
    float boost = max(0.75, emissive) * (dusk ? 1.2 : 0.95);
    float core = 0.88 + 0.14 * ndotv;
    float hot = ndotv > 0.72 ? (ndotv - 0.72) * 85.0 : 0.0;
    return clamp(vec3(
      tr255.r * boost * core + hot + slCol.r * 0.2 + ptW * 0.25,
      tr255.g * boost * core + hot + slCol.g * 0.2 + ptW * 0.18 + ptC * 0.2,
      tr255.b * boost * core + hot + slCol.b * 0.2 + ptC * 0.25
    ), 0.0, 255.0);
  }
  float ndotl = dot(N, uSunDir);
  vec3 H = normalize(uSunDir + V);
  float ndoth = max(0.0, dot(N, H));
  float fresnel = pow(1.0 - ndotv, 3.0);
  float zAbs = abs(N.z);
  float softH = clamp01(-0.272 * N.x + 0.385 * N.y + 0.882 * zAbs);
  float softH32 = pow(softH, 32.0);
  float side8 = pow(clamp01(0.89 * N.x + 0.18 * N.y + 0.417 * zAbs), 8.0);
  vec3 cel = celLighting(N, uSunDir, uAmbient, uKeyGain, inside, sunVis);
  float mul = ao * ptStr;
  float fillVis = (dusk ? 0.45 : 1.0) * mul;
  float em = emissive * (dusk ? 1.05 : 0.42);
  float sunSpecGate = ndotl > 0.0 ? sunVis : 0.12;

  float ax = abs(N.x); float ay = abs(N.y);
  float mu = (ay >= ax && ay >= zAbs) ? w.x : ((ax >= zAbs) ? w.z : w.x);
  float mv = (ay >= ax && ay >= zAbs) ? w.z : w.y;

  float reflY = 2.0 * dot(N, V) * N.y - V.y;
  float skyMix = clamp01(reflY * 1.4 + 0.35);
  vec3 env = mix(vec3(74.0, 70.0, 78.0), uBgColor, skyMix);
  vec3 diff = tr255 * max(vec3(em), cel * mul);
  vec3 spec = vec3(0.0);

  if (mat == 13) {
    float bf = bandLimit(pixelM, 0.014);
    float brush = bf > 0.005 ? (noise2(mu * 16.0 + 2.3, mv * 175.0 - 1.1) * 0.65 + noise2(mu * 32.0 - 4.7, mv * 310.0 + 6.9) * 0.35) * bf : 0.0;
    diff = (diff * 0.52 + env * (tr255 / 255.0) * 0.45 * mul) * (1.0 + brush * 0.055);
    float s = (pow(ndoth, 64.0) * 215.0 * (ndotl > -0.1 ? (0.2 + 0.8 * sunVis) : 0.2) * mul + fresnel * 96.0 * mul) * (1.0 + brush * 0.14);
    float cL = (32.0 * softH32 + 18.0 * side8) * fillVis * (1.0 + brush * 0.1);
    spec = vec3(s + cL * 0.96, s + cL * 0.99, s * 1.03 + cL * 1.06);
  } else if (mat == 14) {
    diff = diff * 0.60 + env * (tr255 / 255.0) * 0.26 * mul;
    float s = pow(ndoth, 38.0) * 0.92 * (ndotl > 0.0 ? sunVis : 0.15) * mul + fresnel * 0.28 * mul + (0.24 * softH32 + 0.12 * side8) * fillVis;
    spec = s * vec3(min(255.0, tr255.r * 0.55 + 140.0), min(255.0, tr255.g * 0.55 + 128.0), min(255.0, tr255.b * 0.4 + 82.0));
  } else if (mat == 16) {
    diff = diff * 0.62 + env * (tr255 / 255.0) * 0.24 * mul;
    float s = pow(ndoth, 32.0) * 0.88 * (ndotl > 0.0 ? sunVis : 0.15) * mul + fresnel * 0.24 * mul + (0.22 * softH32 + 0.11 * side8) * fillVis;
    spec = s * vec3(min(255.0, tr255.r * 0.6 + 124.0), min(255.0, tr255.g * 0.55 + 98.0), min(255.0, tr255.b * 0.5 + 78.0));
  } else if (mat == 15) {
    float f1 = bandLimit(pixelM, 0.04); float f2 = bandLimit(pixelM, 0.018);
    float grain = (f1 > 0.005 ? noise2(mu * 48.0 + 1.9, mv * 48.0 - 3.7) * 0.65 * f1 : 0.0) +
                  (f2 > 0.005 ? noise2(mu * 110.0 + 5.7, mv * 110.0 - 3.1) * 0.35 * f2 : 0.0);
    diff *= 1.0 + grain * 0.055;
    float s = (pow(ndoth, 22.0) * 105.0 * sunSpecGate * mul + fresnel * 42.0 * mul + (22.0 * softH32 + 16.0 * side8) * fillVis) * (1.0 + grain * 0.16);
    spec = s * vec3(0.92, 0.96, 1.05);
  } else if (mat == 17) {
    diff *= 0.86 + 0.14 * (ndotl * 0.5 + 0.5);
    float s = pow(ndoth, 6.0) * 18.0 * max(0.0, ndotl) * sunVis * mul + fresnel * 24.0 * mul;
    spec = s * vec3(0.90, 0.94, 1.02);
  } else {
    float pf = bandLimit(pixelM, 0.045);
    float bc = (tr255.r + tr255.g + tr255.b) > 580.0 ? 0.35 : 1.0;
    float peel = pf > 0.005 ? noise2(mu * 26.0 - 1.4, mv * 26.0 + 3.8) * pf * bc : 0.0;
    float s = (pow(ndoth, 52.0) * 155.0 * sunSpecGate * mul + fresnel * 56.0 * mul + (30.0 * softH32 + 16.0 * side8) * fillVis) * (1.0 + peel * 0.09);
    spec = s * vec3(1.0, 0.99, 0.98);
  }
  return clamp(diff + spec + slCol + vec3(ptW, ptW * 0.70, ptW * 0.23) + vec3(ptC * 0.58, ptC * 0.86, ptC), 0.0, 255.0);
}

vec3 applyWetPuddleGl(vec3 lit, float roughness, vec3 w, vec3 gN, vec3 pN, vec3 V, bool dusk, float ptW, vec3 slCol) {
  float puddleMix = smooth01((0.24 - roughness) / 0.16);
  if (puddleMix <= 0.001) return lit;
  vec3 rN = normalize(mix(pN, gN, puddleMix * 0.88));
  float ndotv = clamp01(dot(rN, V));
  vec3 rv = 2.0 * ndotv * rN - V;
  float hBand = exp(-rv.y * rv.y * 14.0);
  float zenith = clamp01(rv.y * 1.5);
  vec3 refl = vec3(
    uBgColor.r * (0.78 + 0.16 * hBand - 0.08 * zenith) + 16.0 * hBand,
    uBgColor.g * (0.82 + 0.15 * hBand - 0.04 * zenith) + 18.0 * hBand,
    uBgColor.b * (0.90 + 0.12 * hBand + 0.04 * zenith) + 22.0 * hBand
  );
  if (rv.z > -0.1 && rv.y < 0.55) {
    float sil = smooth01((rv.z + 0.1) / 0.4) * smooth01((0.55 - rv.y) / 0.3);
    float fMask = smooth01((4.5 - w.z) / 5.0);
    refl *= vec3(1.0 - 0.32 * sil * fMask, 1.0 - 0.32 * sil * fMask, 1.0 - 0.26 * sil * fMask);
    if (w.x > -10.0 && w.x < 28.0) {
      float bw = (w.x < 0.0 || w.x > 14.0) ? 1.0 : 0.25;
      float bc = (w.x >= 1.5 && w.x <= 12.5) ? 1.0 : 0.15;
      float ac = exp(-pow((w.x + 1.2) / 1.4, 2.0));
      float bg = (dusk ? 0.55 : 0.35) * sil * fMask;
      refl += vec3(42.0 * bw + 16.0 * bc + 12.0 * ac, 30.0 * bw + 28.0 * bc + 44.0 * ac, 14.0 * bw + 38.0 * bc + 46.0 * ac) * bg;
    }
  }
  refl = min(vec3(255.0), refl + slCol * 0.42 + vec3(0.22, 0.16, 0.06) * ptW);
  float reflWt = puddleMix * (0.08 + 0.72 * pow(1.0 - ndotv, 4.0));
  return min(vec3(255.0), lit * (1.0 - 0.26 * puddleMix) * (1.0 - reflWt) + refl * reflWt);
}

vec3 materialDebugColor(int mat) {
  if (mat == 0) return vec3(184.0, 78.0, 62.0) / 255.0;
  if (mat == 1) return vec3(164.0, 174.0, 178.0) / 255.0;
  if (mat == 2) return vec3(78.0, 82.0, 92.0) / 255.0;
  if (mat == 3) return vec3(188.0, 168.0, 142.0) / 255.0;
  if (mat == 4) return vec3(195.0, 224.0, 210.0) / 255.0;
  if (mat == 5) return vec3(196.0, 128.0, 72.0) / 255.0;
  if (mat == 6) return vec3(162.0, 114.0, 78.0) / 255.0;
  if (mat == 7) return vec3(232.0, 218.0, 198.0) / 255.0;
  if (mat == 8) return vec3(94.0, 114.0, 134.0) / 255.0;
  if (mat == 9) return vec3(128.0, 138.0, 152.0) / 255.0;
  if (mat == 10) return vec3(224.0, 88.0, 66.0) / 255.0;
  if (mat == 11) return vec3(108.0, 188.0, 236.0) / 255.0;
  if (mat == 12) return vec3(48.0, 162.0, 168.0) / 255.0;
  return vTintEm.rgb;
}

void main() {
  if (vLinearZ <= 0.03) discard;
  vec3 N = normalize(vNorm);
  float ownerId = vIds0.z;
  outMeta = vec4(vLinearZ, ownerId, 0.0, 1.0);

  if (uDebugMode == 3) {
    outColor = vec4(materialDebugColor(int(vIds0.x + 0.5)), 1.0);
    return;
  }
  if (uDebugMode == 4) {
    float s = clamp01(1.0 - vLinearZ / 32.0);
    outColor = vec4(vec3(s), 1.0);
    return;
  }
  if (uDebugMode == 5) {
    outColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  vec3 V = uOrtho != 0 ? -uCamFwd : normalize(uCamEye - vWorldPos);
  float cosine = max(0.22, abs(dot(N, V)));
  float pixelM = (uOrtho != 0 ? (1.0 / uCamF) : (vLinearZ / uCamF)) / cosine;

  int mat = int(vIds0.x + 0.5);
  int wRole = int(vIds0.y + 0.5);
  bool isInside = wRole == 1;
  bool isAnat = ownerId >= 1999.5;
  bool isMech = isAnat && mat >= 13;
  bool wet = uWeatherFlags.x > 0.5;
  bool dusk = uWeatherFlags.y > 0.5;
  int cond = (wet && wRole == 0) ? 3 : int(vIds0.w + 0.5);
  int signIdx = int(floor(vIds1.x + 0.5));
  bool isLabel = vIds1.y > 0.5;

  bool applyAo = (uDebugMode == 0 || uDebugMode == 2);
  float ao = applyAo ? architecturalAo(vWorldPos, N.y, uCanopyIntact != 0) : 1.0;
  if (applyAo) {
    float secAo = sampleSectorAoGl(vWorldPos, N);
    ao = max(0.60, min(ao, secAo) * 0.72 + ao * secAo * 0.28);
  }
  vec3 pt = evalPointTerm(vWorldPos, wRole);
  float ptWarmScale = uLightCount > 0 ? (wRole == 3 ? 1.0 : (isInside && !dusk && !wet ? 0.85 : 0.42)) : 1.0;
  float ptCoolScale = (cond == 3 && N.y > 0.7) ? 0.0 : 1.0;
  float ptW = pt.y * ptWarmScale;
  float ptC = pt.z * ptCoolScale;
  float sunVis = sampleSunShadowGl(vWorldPos, N);

  vec3 litRgb;
  if (isLabel && vUvSpanOp.x >= 0.0 && vUvSpanOp.x <= 1.0 && vUvSpanOp.y >= 0.0 && vUvSpanOp.y <= 1.0) {
    vec2 lUv = vec2(vLabelOrGlass.x + vUvSpanOp.x * vLabelOrGlass.z, vLabelOrGlass.y + (1.0 - vUvSpanOp.y) * vLabelOrGlass.w);
    if (texture(uLabelAtlas, lUv).r > 0.5) {
      vec3 cel = celLighting(N, uSunDir, uAmbient, uKeyGain, isInside, sunVis);
      vec3 slCol = evalSceneLightsGl(vWorldPos, N, isInside, applyAo);
      float mul = ao * pt.x;
      float emLabel = max(vTintEm.w * (dusk ? 1.05 : 0.42), vTintEm.w > 0.0 ? (dusk ? 0.92 : 0.72) : 0.0);
      litRgb = vFgColor * 255.0 * max(vec3(emLabel), cel * mul) + slCol + vec3(ptW, ptW * 0.70, ptW * 0.23) + vec3(ptC * 0.58, ptC * 0.86, ptC);
      float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
      outColor = vec4(mix(clamp(litRgb, 0.0, 255.0), uBgColor, fog) / 255.0, 1.0);
      return;
    }
  }

  if (isMech) {
    vec3 slCol = evalSceneLightsGl(vWorldPos, N, isInside, applyAo);
    litRgb = shadeMechanicalGl(mat, vTintEm.rgb * 255.0, vTintEm.w, N, vWorldPos, pixelM, V, isInside, dusk, ao, sunVis, pt.x, ptW, ptC, slCol);
  } else {
    bool usedRgbSign = (signIdx >= 0 && uRgbSigns != 0 && uUseAtlas != 0);
    vec3 surfRgb = vTintEm.rgb * 255.0;
    vec3 pN = N;
    float roughness = cond == 3 ? 0.4 : 0.75;
    if (usedRgbSign) {
      float pixelUv = pixelM / max(1e-4, vUvSpanOp.z);
      float sLod = clamp(log2(max(1e-4, pixelUv) * 512.0) - 0.55, 0.0, 7.0);
      surfRgb = textureLod(uSignAtlas, vec3(clamp01(vUvSpanOp.x), clamp01(vUvSpanOp.y), float(signIdx)), sLod).rgb * 255.0;
    } else {
      vec2 bump;
      if (uUseAtlas != 0 && mat < 12) {
        sampleAtlasMat(mat, vTintEm.rgb * 255.0, vUvSpanOp.x, vUvSpanOp.y, pixelM, N.y, cond, surfRgb, bump, roughness);
      } else if (mat < 13) {
        sampleProceduralMat(mat, vTintEm.rgb * 255.0, vUvSpanOp.x, vUvSpanOp.y, pixelM, N.y, cond, surfRgb, bump, roughness);
      } else {
        bump = vec2(0.0);
      }
      if (uRelief > 0.0 && mat != 12 && (bump.x != 0.0 || bump.y != 0.0)) {
        pN = perturbNormalTan(N, vTan, vBitan, bump.x, bump.y);
      }
      if (isAnat && mat == 12) {
        float weave = sin(vUvSpanOp.x * 46.0) * sin(vUvSpanOp.y * 46.0) * 0.035 * max(0.0, 1.0 - pixelM * 8.0);
        surfRgb = clamp(surfRgb * (1.0 + weave), 0.0, 255.0);
      }
    }

    float ground = applyAo ? verticalGrounding(vWorldPos.y, N.y, isInside, vIds1.z, vIds1.w) : 1.0;
    float mul = max(0.66, ao * ground) * pt.x;
    float celSunVis = usedRgbSign ? (0.60 + 0.40 * sunVis) : sunVis;
    vec3 cel = celLighting(pN, uSunDir, uAmbient, uKeyGain, isInside, celSunVis);
    vec3 slCol = evalSceneLightsGl(vWorldPos, pN, isInside, applyAo);

    vec3 shadeFactor;
    vec3 spec = vec3(0.0);
    if (usedRgbSign) {
      if (dusk) {
        shadeFactor = vTintEm.w >= 0.15
          ? max(vec3(0.92, 0.90, 0.84), cel * mul) * vec3(1.05, 0.99, 0.92)
          : max(vec3(0.42, 0.40, 0.38), cel * mul);
      } else {
        float df = signIdx == 3 ? 0.88 : 0.94;
        shadeFactor = max(vec3(df), cel * mul);
      }
    } else {
      float em = vTintEm.w * (dusk ? 1.05 : 0.42);
      shadeFactor = max(vec3(em), cel * mul);
      spec = studioSpecularGl(mat, pN, V, uKeyGain, mul, cond == 3, dusk, roughness, sunVis);
    }

    litRgb = surfRgb * shadeFactor + slCol + vec3(ptW, ptW * 0.70, ptW * 0.23) + vec3(ptC * 0.58, ptC * 0.86, ptC);
    if (!usedRgbSign && cond == 3 && N.y > 0.7 && roughness < 0.24) {
      litRgb = applyWetPuddleGl(litRgb, roughness, vWorldPos, N, pN, V, dusk, ptW, slCol);
    }
    litRgb = min(vec3(255.0), litRgb + spec);
  }

  if (applyAo) litRgb *= vLight;
  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  outColor = vec4(mix(litRgb, uBgColor, fog) / 255.0, 1.0);
}
`

export const ENV_GLASS_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec3 vWorldPos;
in vec3 vNorm;
in vec4 vUvSpanOp;
in vec4 vTintEm;
in vec4 vIds0;
in vec4 vLabelOrGlass;
in float vLinearZ;

out vec4 outColor;

uniform vec3 uCamEye;
uniform vec3 uCamFwd;
uniform int uOrtho;
uniform float uAmbient;
uniform float uKeyGain;
uniform float uHaze;
uniform vec3 uBgColor;
uniform int uCanopyIntact;

${COMMON_GLSL_HELPERS}
${OCCLUSION_AND_LIGHTS_GLSL}

void main() {
  if (vLinearZ <= 0.03) discard;
  vec3 N = normalize(vNorm);
  vec3 V = uOrtho != 0 ? -uCamFwd : normalize(uCamEye - vWorldPos);
  int mat = int(vIds0.x + 0.5);
  int wRole = int(vIds0.y + 0.5);
  bool isInside = wRole == 1;
  bool dusk = uWeatherFlags.y > 0.5;
  bool wet = uWeatherFlags.x > 0.5;
  vec3 base255 = vTintEm.rgb * 255.0;
  float alpha = vUvSpanOp.w;
  vec3 rgb;

  if (mat == 11) {
    float dotNV = dot(N, V);
    if (dotNV < 0.0) { N = -N; dotNV = -dotNV; }
    float ndotv = clamp01(dotNV);
    float fresnel = 0.06 + 0.56 * pow(1.0 - ndotv, 4.0);
    vec3 rv = 2.0 * dotNV * N - V;
    float az = rv.x * 2.8 - rv.z * 1.9;
    float roofH = 0.03 + 0.13 * hashInt01(int(floor(az * 3.6)));
    float skyMix = smooth01((rv.y - 0.02) / 0.28);
    float hBand = exp(-pow((rv.y - 0.03) * 8.5, 2.0));
    vec3 skyC = vec3(uBgColor.r * 0.88 + 14.0 + (dusk ? 18.0 : 8.0) * hBand, uBgColor.g * 0.92 + 16.0 + (dusk ? 10.0 : 12.0) * hBand, min(255.0, uBgColor.b * 1.04 + 22.0));
    vec3 horC = dusk ? (uBgColor * vec3(0.62, 0.54, 0.66) + vec3(88.0, 64.0, 68.0)) : (uBgColor * vec3(0.54, 0.56, 0.60) + vec3(104.0, 98.0, 92.0));
    vec3 envC = mix(horC, skyC, skyMix);
    if (rv.y < roofH) {
      float silMask = smooth01((roofH - rv.y) / 0.025);
      float lowFade = smooth01(-rv.y / 0.18);
      vec3 cityC = (uBgColor * vec3(0.24, 0.25, 0.30) + vec3(34.0, 36.0, 44.0)) * vec3(1.0 - 0.35 * lowFade, 1.0 - 0.35 * lowFade, 1.0 - 0.32 * lowFade);
      envC = mix(envC, cityC, silMask);
    }
    float edgeDist = min(min(clamp01(vLabelOrGlass.x), clamp01(1.0 - vLabelOrGlass.x)), min(clamp01(vLabelOrGlass.y), clamp01(1.0 - vLabelOrGlass.y)));
    float vignette = 0.80 + 0.20 * smooth01(edgeDist / 0.09);
    vec3 H = normalize(uSunDir + V);
    float ndotl = dot(N, uSunDir);
    float ndoth = clamp01(dot(N, H));
    float sunCatch = ndotl > 0.0 ? pow(ndoth, 72.0) * 165.0 * clamp01(uKeyGain / 1.35) * (dusk ? 0.65 : 1.0) : 0.0;
    vec3 lSpec = vec3(0.0);
    for (int i = 0; i < 32; i++) {
      if (i >= uLightCount) break;
      vec4 pr = uLightPosRad[i];
      vec4 ci = uLightColInt[i];
      if (ci.a <= 0.02) continue;
      vec3 ld = pr.xyz - vWorldPos;
      float d2 = dot(ld, ld);
      if (d2 >= pr.w * pr.w || d2 < 1e-8) continue;
      float d = sqrt(d2);
      vec3 ldir = ld / d;
      if (dot(N, ldir) <= 0.0) continue;
      vec3 lh = normalize(ldir + V);
      float fall = 1.0 - d / pr.w;
      lSpec += ci.rgb * pow(clamp01(dot(N, lh)), 48.0) * fall * fall * ci.a * 0.65;
    }
    float tintScale = 1.0 - fresnel * 0.65;
    rgb = min(vec3(255.0), (base255 * vec3(0.82, 0.82, 0.84) * tintScale + envC * fresnel + sunCatch * vec3(1.04, 0.99, 0.94) + lSpec) * vignette);
    float specBoost = clamp01((sunCatch + (lSpec.r + lSpec.g + lSpec.b) * 0.33) / 255.0);
    alpha = clamp01(alpha + fresnel * 0.48 + specBoost * 0.35);
  } else {
    float sunVis = sampleSunShadowGl(vWorldPos, N);
    vec3 cel = celLighting(N, uSunDir, uAmbient, uKeyGain, isInside, sunVis);
    vec3 slCol = evalSceneLightsGl(vWorldPos, N, isInside, true);
    float ao = architecturalAo(vWorldPos, N.y, uCanopyIntact != 0);
    vec3 pt = evalPointTerm(vWorldPos, wRole);
    float ptW = pt.y * (uLightCount > 0 ? (isInside && !dusk && !wet ? 0.85 : 0.42) : 1.0);
    float ptC = pt.z;
    float em = vTintEm.w * (dusk ? 1.05 : 0.42);
    rgb = min(vec3(255.0), base255 * max(vec3(em), cel * (ao * pt.x)) + slCol + vec3(ptW, ptW * 0.70, ptW * 0.23) + vec3(ptC * 0.58, ptC * 0.86, ptC));
  }

  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  outColor = vec4(mix(rgb, uBgColor, fog) / 255.0, alpha);
}
`

export const SPLAT_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aCenter;
layout(location = 2) in vec3 aNormal;
layout(location = 3) in float aRadius;
layout(location = 4) in vec4 aColor;

uniform mat4 uViewMat;
uniform mat4 uProjMat;
uniform mat4 uModel;
uniform float uScale;
uniform vec2 uViewport;
uniform int uOrtho;
uniform float uCamF;
uniform int uUnlit;
uniform float uAmbient;
uniform vec3 uSunDir;

out vec2 vLocal;
out vec4 vColor;
out float vLinearZ;
out vec3 vWorldPos;
out vec3 vWorldNorm;

void main() {
  if (aColor.a <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocal = vec2(2.0);
    vColor = vec4(0.0);
    vLinearZ = 0.0;
    vWorldPos = vec3(0.0);
    vWorldNorm = vec3(0.0, 1.0, 0.0);
    return;
  }
  vec4 wp = uModel * vec4(aCenter, 1.0);
  vec4 cp = uViewMat * wp;
  float worldScale = length(uModel[0].xyz);
  float r = aRadius * uScale * worldScale;
  if (cp.z + r < 0.03) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocal = vec2(2.0);
    vColor = vec4(0.0);
    vLinearZ = 0.0;
    vWorldPos = vec3(0.0);
    vWorldNorm = vec3(0.0, 1.0, 0.0);
    return;
  }
  float zc = max(0.03, cp.z);
  float inv = uOrtho != 0 ? uCamF : (uCamF / zc);
  float rPx = max(0.75, inv * r);

  vec3 wn = normalize(mat3(uModel) * aNormal);
  float diff = clamp(dot(uSunDir, wn), 0.0, 1.0);
  float shade = uUnlit != 0 ? 1.0 : (uAmbient + (1.0 - uAmbient) * diff * 1.35);

  vec4 centerClip = uProjMat * vec4(cp.xy, zc, 1.0);
  vec2 offsetNdc = aCorner * (vec2(rPx * 2.0) / uViewport);
  gl_Position = vec4(centerClip.xy + offsetNdc * centerClip.w, centerClip.z, centerClip.w);
  gl_PointSize = rPx * 2.0;
  vLocal = aCorner;
  vColor = vec4(min(vec3(1.0), aColor.rgb * shade), aColor.a);
  vLinearZ = zc;
  vWorldPos = wp.xyz;
  vWorldNorm = wn;
}
`

export const SPLAT_OPAQUE_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform int uPoints;
in vec2 vLocal;
in vec4 vColor;
in float vLinearZ;
in vec3 vWorldPos;
in vec3 vWorldNorm;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outMeta;

uniform float uHaze;
uniform vec3 uBgColor;
uniform float uOwnerId;
uniform int uApplySceneLights;
uniform int uActorInside;
layout(location = 2) out vec4 outCenter;
layout(location = 3) out vec4 outNormal;

void main() {
  vec2 local = uPoints != 0 ? gl_PointCoord * 2.0 - 1.0 : vLocal;
  if (dot(local, local) > 1.0 || vLinearZ <= 0.0 || vColor.a < 0.995) discard;
  // Preserve the splat center, not a reconstructed point on the billboard.
  outCenter = vec4(vWorldPos, float(uActorInside));
  outNormal = vec4(vWorldNorm, float(uApplySceneLights));
  vec3 col255 = vColor.rgb * 255.0;
  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  vec3 col = mix(col255, uBgColor, fog) / 255.0;
  outColor = vec4(uApplySceneLights != 0 ? vColor.rgb : col, 1.0);
  outMeta = vec4(vLinearZ, uOwnerId, 0.0, 1.0);
}
`

export const SPLAT_BLEND_FRAG = `#version 300 es
precision highp float;
uniform int uPoints;
in vec2 vLocal;
in vec4 vColor;
in float vLinearZ;

out vec4 outColor;

uniform float uHaze;
uniform vec3 uBgColor;

void main() {
  vec2 local = uPoints != 0 ? gl_PointCoord * 2.0 - 1.0 : vLocal;
  if (dot(local, local) > 1.0 || vLinearZ <= 0.0 || vColor.a <= 0.001 || vColor.a >= 0.995) discard;
  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  vec3 col = mix(vColor.rgb * 255.0, uBgColor, fog) / 255.0;
  outColor = vec4(col, vColor.a);
}
`

export const GARMENT_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec4 aJoints;
layout(location = 4) in vec4 aWeights;
layout(location = 5) in float aPatchIdx;

uniform sampler2D uJointPalette;
uniform mat4 uViewMat;
uniform mat4 uProjMat;

out vec3 vWorldPos;
out vec3 vNorm;
out vec2 vUv;
flat out int vPatchIdx;
out float vLinearZ;

mat4 loadJoint(int j) {
  return mat4(
    texelFetch(uJointPalette, ivec2(0, j), 0),
    texelFetch(uJointPalette, ivec2(1, j), 0),
    texelFetch(uJointPalette, ivec2(2, j), 0),
    texelFetch(uJointPalette, ivec2(3, j), 0)
  );
}

void main() {
  vec3 wp = vec3(0.0);
  vec3 wn = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    float wt = k == 0 ? aWeights.x : (k == 1 ? aWeights.y : (k == 2 ? aWeights.z : aWeights.w));
    if (wt == 0.0) continue;
    int j = int((k == 0 ? aJoints.x : (k == 1 ? aJoints.y : (k == 2 ? aJoints.z : aJoints.w))) + 0.5);
    mat4 m = loadJoint(j);
    wp += wt * (m * vec4(aPos, 1.0)).xyz;
    wn += wt * (mat3(m) * aNorm);
  }
  vWorldPos = wp;
  vNorm = normalize(wn);
  vUv = aUv;
  vPatchIdx = int(aPatchIdx + 0.5);
  vec4 cp = uViewMat * vec4(wp, 1.0);
  vLinearZ = cp.z;
  gl_Position = uProjMat * cp;
}
`

export const GARMENT_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

in vec3 vWorldPos;
in vec3 vNorm;
in vec2 vUv;
flat in int vPatchIdx;
in float vLinearZ;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outMeta;

uniform sampler2D uPatchTex; // width=4 (0: dyeRgb+texScale, 1: trimRgb+role, 2: threadRgb+packedFlags, 3: opacity)
uniform sampler2DArray uGarmentAtlas; // 8 x 128x128 R8
uniform vec3 uCamEye;
uniform vec3 uCamFwd;
uniform int uOrtho;
uniform float uCamF;
uniform float uHaze;
uniform vec3 uBgColor;
uniform float uOwnerId;
uniform int uApplySceneLights;
uniform int uActorInside;

// Optional studio cloth lamp uniforms
uniform int uLampsActive;
uniform int uLampLook; // 0=Studio, 1=Portrait, 2=Sunset, 3=Neon
uniform vec4 uLampParams; // key, fill, rim, amount
uniform vec3 uLampLightDir;
uniform vec3 uLampViewDir;
uniform vec3 uLampFillTint;
uniform vec3 uLampKeyTint;
uniform vec3 uLampEdgeTint;

${COMMON_GLSL_HELPERS}
${OCCLUSION_AND_LIGHTS_GLSL}

float wavePeriodic(float x) {
  return 2.0 * smooth01(abs(x - floor(x) - 0.5) * 2.0) - 1.0;
}

float badgeMask(int patchStyle, float u, float v, float pixel) {
  float x = abs(u - 0.5);
  float y = v - 0.5;
  float aa = max(0.002, pixel / 0.05);
  if (patchStyle == 2) return clamp01(0.5 + min(0.36 - x, 0.092 - abs(y)) / aa);
  if (patchStyle == 0) return 0.0;
  float sector = 6.2831853 / 5.0;
  float angle = atan(x, y);
  float a = abs(angle - sector * floor(angle / sector + 0.5));
  float r = length(vec2(x, y));
  return clamp01(0.5 + (0.43 * 0.309 - r * cos(a - 1.257)) / aa);
}

void main() {
  vec3 dp1 = dFdx(vWorldPos);
  vec3 dp2 = dFdy(vWorldPos);
  vec2 duv1 = dFdx(vUv);
  vec2 duv2 = dFdy(vUv);
  if (vLinearZ <= 0.03) discard;
  vec3 N = normalize(vNorm);
  vec3 V = uOrtho != 0 ? -uCamFwd : normalize(uCamEye - vWorldPos);
  float cosine = max(0.18, abs(dot(N, V)));
  float pixelM = (uOrtho != 0 ? (1.0 / uCamF) : (vLinearZ / uCamF)) / cosine;

  vec4 p0 = texelFetch(uPatchTex, ivec2(0, vPatchIdx), 0); // dye255, texScale
  vec4 p1 = texelFetch(uPatchTex, ivec2(1, vPatchIdx), 0); // trim255, role (0=none,1=hardware,2=u,3=v,4=patch)
  vec4 p2 = texelFetch(uPatchTex, ivec2(2, vPatchIdx), 0); // thread255, packedInt(mat + pat*16 + cond*64 + hw*256 + patchStyle*1024)
  int packed = int(p2.a + 0.5);
  int mat = packed & 15;
  int pat = (packed >> 4) & 3;
  int cond = (packed >> 6) & 3;
  int hwId = (packed >> 8) & 3;
  int patchStyle = (packed >> 10) & 3;
  int role = int(p1.a + 0.5);

  float zAbs = abs(N.z);
  float h = clamp01(-0.272 * N.x + 0.385 * N.y + 0.882 * zAbs);
  float h4 = pow(h, 4.0);
  float h8 = h4 * h4;
  float h32 = h8 * h8 * h8 * h8;
  float side = clamp01(0.89 * N.x + 0.18 * N.y + 0.417 * zAbs);
  float side8 = pow(side, 8.0);

  vec3 Nlit = N;
  vec3 garmentRgb;
  if (role == 1) {
    vec3 metal = hwId == 0 ? vec3(168.0, 173.0, 179.0) : (hwId == 1 ? vec3(199.0, 150.0, 68.0) : (hwId == 2 ? vec3(153.0, 112.0, 66.0) : vec3(56.0, 56.0, 60.0)));
    garmentRgb = clamp(metal * (0.64 + 0.32 * h4 + 0.23 * side8) + 53.0 * h32 * h32 + 26.0 * side8 * side8, 0.0, 255.0);
  } else {
    float tScale = 1000.0 / max(1e-4, p0.a);
    float x = vUv.x * tScale;
    float y = vUv.y * tScale;
    float pm = max(0.001, pixelM * tScale);
    if (role == 2 || role == 3) {
      float run = role == 2 ? x : y;
      float cov = 0.76 + bandLimit(pm, 4.8) * (stripePeriodic(run / 4.8, pm / 4.8, 0.76) - 0.76);
      float g = 0.97 + 0.05 * bandLimit(pm, 2.4) * wavePeriodic(run / 2.4);
      garmentRgb = clamp(mix(p1.rgb, p2.rgb, cov) * g + 6.0 * h8, 0.0, 255.0);
    } else if (role == 4) {
      float emb = bandLimit(pm, 1.6) * wavePeriodic(((vUv.x + vUv.y * 0.22) * 31.0) / p0.a);
      garmentRgb = clamp(mix(p1.rgb, p2.rgb, badgeMask(patchStyle, vUv.x, vUv.y, pixelM)) * (1.0 + 0.09 * emb) + 9.0 * h8, 0.0, 255.0);
    } else {
      float patMix = 0.0;
      if (pat != 0) {
        float sa = stripePeriodic(y / 38.0, pm / 38.0, 0.26);
        if (pat == 1) patMix = 0.84 * sa;
        else {
          float sb = stripePeriodic(x / 38.0, pm / 38.0, 0.26);
          patMix = 0.43 * (sa + sb) + 0.14 * sa * sb;
        }
      }
      float cloud = noise2(x / 31.0 + 17.0, y / 37.0) * bandLimit(pm, 62.0);
      float repeatMm = 90.0 * 0.96 * 128.0 / 136.0;
      float relief = 0.0;
      if (pm < repeatMm * 0.25) {
        float bl = bandLimit(pm, repeatMm * 0.5);
        float lod = clamp(log2((pm * 128.0) / repeatMm), 0.0, 5.0);
        float raw = textureLod(uGarmentAtlas, vec3(x / repeatMm, y / repeatMm, float(mat)), lod).r;
        relief = ((raw * 255.0 - 128.0) / 40.0) * bl;
        float texelMm = max(repeatMm / 128.0, pm * 0.5);
        float rawU = textureLod(uGarmentAtlas, vec3((x + texelMm) / repeatMm, y / repeatMm, float(mat)), lod).r;
        float rawV = textureLod(uGarmentAtlas, vec3(x / repeatMm, (y + texelMm) / repeatMm, float(mat)), lod).r;
        float rU = ((rawU * 255.0 - 128.0) / 40.0) * bl;
        float rV = ((rawV * 255.0 - 128.0) / 40.0) * bl;
        float dhdu = rU - relief;
        float dhdv = rV - relief;
        float det = duv1.x * duv2.y - duv1.y * duv2.x;
        if (abs(det) > 1e-6) {
          float invDet = 1.0 / det;
          vec3 tRaw = (dp1 * duv2.y - dp2 * duv1.y) * invDet;
          vec3 bRaw = (dp2 * duv1.x - dp1 * duv2.x) * invDet;
          tRaw -= N * dot(N, tRaw);
          bRaw -= N * dot(N, bRaw);
          float tl = length(tRaw);
          float blLen = length(bRaw);
          if (tl > 1e-5 && blLen > 1e-5) {
            vec3 T = tRaw / tl;
            vec3 B = bRaw / blLen;
            float bumpScale = mat == 2 ? 0.42 : (mat == 0 || mat == 7 ? 0.34 : (mat == 5 ? 0.28 : 0.22));
            Nlit = normalize(N - (T * dhdu + B * dhdv) * bumpScale);
          }
        }
      }
      float con = mat == 2 ? 0.165 : (mat == 7 ? 0.16 : (mat == 0 ? 0.17 : (mat == 6 || mat == 1 ? 0.105 : (mat == 4 ? 0.125 : (mat == 3 ? 0.045 : 0.14)))));
      float amt = con * relief;
      float gain = 1.0 + 0.042 * cloud + amt;
      float lift = 24.0 * amt;
      if (mat == 2) lift += (12.0 * h8 + 34.0 * h32 + 18.0 * h32 * h32 + 16.0 * side8) * max(0.25, 1.0 + 0.26 * relief);
      else if (mat == 0) lift += 4.0 + 4.0 * h8;
      else if (mat == 7) lift += 5.0 * h4;
      else if (mat == 6) lift += 4.0 * h8;
      else if (mat == 5) lift += 7.0 * h8 + 5.0 * side8;
      else if (mat == 4) lift += 3.0 * h4 + 7.0 * (1.0 - zAbs) * (1.0 - zAbs);
      else if (mat == 3) {
        float rib = clamp01(1.0 - 2.7 * (N.y - 0.31) * (N.y - 0.31));
        lift += (46.0 * rib * rib * h4 + 22.0 * side8) * (1.0 + 0.08 * relief);
      } else lift += 3.0 * h4;

      if (cond != 0) {
        float grain = pm < 8.0 ? noise2((0.8 * x - 0.6 * y) / 6.0, (0.6 * x + 0.8 * y) / 8.0) * bandLimit(pm, 14.0) : 0.0;
        float wash = clamp01(0.55 + 0.5 * cloud + 0.24 * grain);
        if (cond == 1) { gain *= 0.84; lift += 25.0 + 16.0 * wash; }
        else if (cond == 3) { float rub = wash * wash; gain *= 1.0 - 0.12 * rub; lift += rub * (26.0 + 12.0 * h8); }
        else {
          float scuff = noise2(x / 23.0 + 8.0, y / 3.0) * bandLimit(pm, 7.0);
          float fray = smooth01((wash + 0.36 * scuff + 0.06 * relief - 0.74) * 2.9);
          gain *= 0.94 - 0.21 * fray;
          lift += 10.0 + 57.0 * fray;
        }
      }
      garmentRgb = clamp(mix(p0.rgb, p1.rgb, patMix) * gain + lift, 0.0, 255.0);
    }
  }

  float sunVis = 1.0;
  if (uApplySceneLights != 0 && uActorInside == 0 && uShadowValid != 0 && uWeatherFlags.y < 0.5 && uWeatherFlags.z < 0.5) {
    sunVis = sampleSunShadowGl(vWorldPos, Nlit);
  }
  float sunShadowMul = mix(0.32, 1.0, sunVis);

  vec3 finalRgb;
  if (uLampsActive != 0) {
    float keyW = uLampParams.x;
    float fillW = uLampParams.y;
    float rimW = uLampParams.z;
    float amt = uLampParams.w;
    float lDot = dot(Nlit, uLampLightDir);
    float diff = clamp01((lDot + 0.22) / 1.22);
    vec3 rimVec = normalize(vec3(-uLampLightDir.x, 0.46, -0.55));
    float facing = clamp01(1.0 - abs(dot(Nlit, uLampViewDir)));
    float back = clamp01(dot(Nlit, rimVec));
    float edge = rimW * facing * facing * back;
    float d2 = diff * diff;
    float skyL = 0.11 + fillW * (0.84 + 0.12 * Nlit.y);
    float directL = keyW * diff * 0.78 * sunShadowMul;
    float specL = keyW * d2 * d2 * 13.0 * sunShadowMul;
    float stripL = (uLampLook == 3 ? rimW * facing * back : edge) * 0.58;
    vec3 litLamp = clamp(
      garmentRgb * skyL * uLampFillTint + (garmentRgb * directL + specL) * uLampKeyTint + stripL * uLampEdgeTint,
      0.0, 255.0
    );
    if (amt < 1.0) {
      float ls = 0.82 + 0.35 * min(0.0, lDot) + 0.47 * max(0.0, lDot) * sunShadowMul;
      float gl = max(0.0, lDot - 0.68) * 36.0 * sunShadowMul;
      float cl = max(0.0, -lDot) * 6.0;
      vec3 baseLit = clamp(garmentRgb * ls + vec3(gl, gl, gl + cl), 0.0, 255.0);
      finalRgb = mix(baseLit, litLamp, amt);
    } else {
      finalRgb = litLamp;
    }
  } else {
    float lDot = dot(Nlit, uSunDir);
    float ls = 0.82 + 0.35 * min(0.0, lDot) + 0.47 * max(0.0, lDot) * sunShadowMul;
    float gl = max(0.0, lDot - 0.68) * 36.0 * sunShadowMul;
    float cl = max(0.0, -lDot) * 6.0;
    finalRgb = clamp(garmentRgb * ls + vec3(gl, gl, gl + cl), 0.0, 255.0);
  }
  if (uApplySceneLights != 0) {
    float garmentSpec = role == 1 ? 0.45 : (mat == 2 ? 0.36 : (mat == 3 ? 0.28 : (mat == 5 ? 0.18 : 0.08)));
    vec3 slSpec = vec3(0.0);
    vec3 slDiff = evalCastSceneLightsGl(vWorldPos, Nlit, V, uActorInside != 0, true, garmentSpec, slSpec);
    finalRgb = clamp(finalRgb + ((garmentRgb / 255.0) * 0.72 + 0.28) * slDiff * 0.92 + slSpec, 0.0, 255.0);
  }

  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  float opacity = texelFetch(uPatchTex, ivec2(3, vPatchIdx), 0).r;
  outColor = vec4(mix(finalRgb, uBgColor, fog) / 255.0, opacity);
  outMeta = vec4(vLinearZ, uOwnerId, 0.0, 1.0);
}
`

export const ATMOSPHERE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aAlpha;
layout(location = 4) in float aMode;

uniform mat4 uViewProj;
uniform mat4 uViewMat;

out vec2 vUv;
out vec3 vColor;
out float vAlpha;
out float vMode;
out float vLinearZ;

void main() {
  vUv = aUv;
  vColor = aColor;
  vAlpha = aAlpha;
  vMode = aMode;
  vec4 wp = vec4(aPos, 1.0);
  vLinearZ = (uViewMat * wp).z;
  gl_Position = uViewProj * wp;
}
`

export const ATMOSPHERE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vColor;
in float vAlpha;
in float vMode;
in float vLinearZ;

out vec4 outColor;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneMeta;
uniform ivec2 uSize;

void main() {
  if (vLinearZ <= 0.03) discard;
  ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), uSize - 1);
  vec4 cur = texelFetch(uSceneColor, px, 0);
  float sceneZ = texelFetch(uSceneMeta, px, 0).r;
  if (sceneZ > 1e8 || vLinearZ >= sceneZ) discard;

  float weight;
  if (vMode > 0.5) {
    float du = 2.0 * vUv.x - 1.0;
    float dv = 2.0 * vUv.y - 1.0;
    float r2 = du * du + dv * dv;
    if (r2 >= 1.0) discard;
    float fall = 1.0 - r2;
    weight = fall * fall * fall;
  } else {
    float u = clamp(vUv.x, 0.0, 1.0);
    float v = clamp(vUv.y, 0.0, 1.0);
    float edgeU = sin(3.14159265 * u);
    float entry = v < 0.12 ? v / 0.12 : 1.0;
    float tail = 1.0 - v;
    weight = edgeU * entry * tail * sqrt(tail);
  }
  if (weight <= 1e-4) discard;
  float depthDiff = sceneZ - vLinearZ;
  float depthFade = depthDiff < 0.35 ? depthDiff / 0.35 : 1.0;
  float aMix = vAlpha * weight * depthFade;
  if (aMix <= 1e-4) discard;

  vec3 cur255 = cur.rgb * 255.0;
  vec3 col255 = vColor * 255.0;
  vec3 add = col255 * aMix * (1.0 - cur255 / 510.0);
  outColor = vec4(add / 255.0, 0.0);
}
`
