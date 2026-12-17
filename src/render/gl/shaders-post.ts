/**
 * WebGL2 GLSL 300 es post-processing shaders: 64^3 palette LUT bake, contact shadows + SSAO,
 * unsharp + weather grade, silhouette/seam outlines, dual-key bloom, Bayer dither quantize,
 * and post-finish hair/lash cards compositing.
 */

import { COMMON_GLSL_HELPERS, OCCLUSION_AND_LIGHTS_GLSL } from './shaders-scene.ts'

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

export const PALETTE_LUT_BAKE_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;

uniform vec3 uPalette[256]; // 0..255 float RGB
uniform int uPaletteLen;

void main() {
  int ix = int(floor(gl_FragCoord.x));
  int iy = int(floor(gl_FragCoord.y));
  int ri = ix & 63;
  int gi = iy & 63;
  int bi = ((iy >> 6) << 3) | (ix >> 6);

  vec3 target = vec3(
    floor(float(ri) * (255.0 / 63.0) + 0.5),
    floor(float(gi) * (255.0 / 63.0) + 0.5),
    floor(float(bi) * (255.0 / 63.0) + 0.5)
  );

  vec3 best = vec3(0.0);
  float bestE = 1e20;
  for (int i = 0; i < 256; i++) {
    if (i >= uPaletteLen) break;
    vec3 p = uPalette[i];
    vec3 d = target - p;
    float e = 2.0 * d.r * d.r + 3.0 * d.g * d.g + d.b * d.b;
    if (e < bestE) {
      bestE = e;
      best = p;
    }
  }
  outColor = vec4(best / 255.0, 1.0);
}
`

export const BLIT_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
void main() {
  outColor = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0);
}
`

export const CONTACT_AO_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 outColor;

uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;
uniform sampler2D uPoolsTex; // width=2 RGBA32F: (0: cx,gy,cz,rx) (1: ryOrRz, strOrDark, centerZ, mode: 0=prop 1=actor)
uniform int uPoolCount;
uniform int uEnableContact;
uniform int uEnableSsao;
uniform ivec2 uSize;

uniform vec3 uCamEye;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uCamF;
uniform int uOrtho;
uniform float uFovGain;

const int SSAO_OFFSETS[64] = int[64](
  2, 0, 0, 2, 4, 4, -4, 4,
  2, 1, -1, 2, 2, 5, -5, 2,
  1, 1, -1, 1, 0, 5, -5, 0,
  1, 2, -2, 1, -2, 5, -5, -2,
  0, 2, -2, 0, -4, 4, -4, -4,
  -1, 2, -2, -1, -5, 2, -2, -5,
  -1, 1, -1, -1, -5, 0, 0, -5,
  -2, 1, -1, -2, -5, -2, 2, -5
);

uniform sampler2D uBodyCenter;
uniform sampler2D uBodyNormal;
uniform vec3 uBgColor;
uniform float uHaze;
${COMMON_GLSL_HELPERS}
${OCCLUSION_AND_LIGHTS_GLSL}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 col255 = texelFetch(uColorTex, px, 0).rgb * 255.0;
  vec2 meta = texelFetch(uMetaTex, px, 0).rg;
  float z = meta.r;
  float owner = meta.g;

  if (z > 90.0 || z <= 0.03) {
    outColor = vec4(col255 / 255.0, 1.0);
    return;
  }

  // Evaluate the light rig once per visible body pixel, after overlapping
  // splats have competed for depth. Garments already have their own shading.
  vec4 body = texelFetch(uBodyNormal, px, 0);
  if (body.w > 0.5) {
    vec4 center = texelFetch(uBodyCenter, px, 0);
    vec3 vWorldPos = center.xyz;
    vec3 vWorldNorm = body.xyz;
    bool inside = center.w > 0.5;
    float nLen = length(vWorldNorm);
    vec3 N = nLen > 1e-5 ? vWorldNorm / nLen : vec3(0.0, 1.0, 0.0);
    vec3 camDelta = uCamEye - vWorldPos;
    vec3 V = dot(camDelta, camDelta) > 1e-6 ? normalize(camDelta) : vec3(0.0, 0.0, 1.0);
    float lumMask = smoothstep(24.0, 72.0, dot(col255, vec3(0.299, 0.587, 0.114)));
    if (!inside && uShadowValid != 0 && uWeatherFlags.y < 0.5 && uWeatherFlags.z < 0.5) {
      float sunVis = sampleSunShadowGl(vWorldPos, N);
      col255 *= mix(0.76, 1.0, sunVis);
    }
    vec3 slSpec = vec3(0.0);
    vec3 slDiff = evalCastSceneLightsGl(vWorldPos, N, V, inside, true, 0.14, slSpec);
    col255 = clamp(col255 + ((col255 / 255.0) * 0.72 + 0.28) * slDiff * 0.90 * lumMask + slSpec * lumMask, 0.0, 255.0);
    float fog = min(0.9, uHaze * max(0.0, z - 3.0));
    col255 = mix(col255, uBgColor, fog);
  }

  // 1. Prop ground contact shadows & actor soft foot shadows (owner == -1)
  if (uEnableContact != 0 && owner < -0.5 && uPoolCount > 0) {
    float scale = uOrtho != 0 ? (1.0 / uCamF) : (z / uCamF);
    float hw = float(uSize.x) * 0.5;
    float hh = float(uSize.y) * 0.5;
    float pxScreen = float(px.x) + 0.5;
    float pyTopDown = float(uSize.y - 1 - px.y) + 0.5;
    float cxCam = (pxScreen - hw) * scale;
    float cyCam = (hh - pyTopDown) * scale;
    vec3 wp = uCamEye + uCamRight * cxCam + uCamUp * cyCam + uCamFwd * z;

    float propAtt = 0.0;
    float actorField = 0.0;
    float actorDark = 0.0;
    for (int i = 0; i < 512; i++) {
      if (i >= uPoolCount) break;
      vec4 a = texelFetch(uPoolsTex, ivec2(0, i), 0);
      vec4 b = texelFetch(uPoolsTex, ivec2(1, i), 0);
      if (b.w < 0.5) {
        if (abs(wp.y - a.y) > 0.07) continue;
        float dx = (wp.x - a.x) / a.w;
        float dz = (wp.z - a.z) / b.x;
        float d2 = dx * dx + dz * dz;
        if (d2 >= 1.0) continue;
        float fall = 1.0 - d2;
        propAtt += fall * fall * b.y;
      } else {
        if (abs(z - b.z) >= 1.1) continue;
        float row = 1.0 - pow((pyTopDown - a.y) / b.x, 2.0);
        if (row <= 0.0) continue;
        float w = row - pow((pxScreen - a.x) / a.w, 2.0);
        if (w > 0.0) {
          actorField += b.y * w * w;
          actorDark = max(actorDark, b.z > -900.0 ? a.z : 0.36);
        }
      }
    }
    if (propAtt > 0.002) {
      col255 = floor(col255 * (1.0 - min(0.42, propAtt)) + 0.5);
    }
    if (actorField >= 0.022 && actorDark > 0.0) {
      float f = 1.0 - clamp(actorField, 0.0, 1.0) * actorDark;
      col255 = floor(col255 * f + 0.5);
    }
  }

  // 2. Depth-buffer SSAO over finite non-Cast architectural pixels
  if (uEnableSsao != 0 && !(owner >= 999.5 && owner < 1999.5) && (col255.r + col255.g + col255.b) <= 710.0) {
    uint hx = uint(px.x) * 73856093u;
    uint hy = uint(uSize.y - 1 - px.y) * 19349663u;
    int rot = int((hx ^ hy) & 7u);
    int base = rot * 8;
    float occSum = 0.0;
    float pairCount = 0.0;
    for (int k = 0; k < 4; k++) {
      int ox = SSAO_OFFSETS[base + k * 2];
      int oy = SSAO_OFFSETS[base + k * 2 + 1];
      ivec2 p1 = px + ivec2(ox, -oy);
      ivec2 p2 = px + ivec2(-ox, oy);
      if (p1.x < 0 || p1.x >= uSize.x || p1.y < 0 || p1.y >= uSize.y) continue;
      if (p2.x < 0 || p2.x >= uSize.x || p2.y < 0 || p2.y >= uSize.y) continue;
      vec2 m1 = texelFetch(uMetaTex, p1, 0).rg;
      vec2 m2 = texelFetch(uMetaTex, p2, 0).rg;
      if ((m1.g >= 999.5 && m1.g < 1999.5) || (m2.g >= 999.5 && m2.g < 1999.5)) continue;
      if (m1.r > 90.0 || m2.r > 90.0) continue;
      pairCount += 1.0;
      float dz1 = z - m1.r;
      float dz2 = z - m2.r;
      bool v1 = dz1 > 0.025 && dz1 < 0.68;
      bool v2 = dz2 > 0.025 && dz2 < 0.68;
      if (!v1 && !v2) continue;
      float cdz1 = dz1 >= 0.68 ? 0.0 : dz1;
      float cdz2 = dz2 >= 0.68 ? 0.0 : dz2;
      float concave = smooth01((cdz1 + cdz2 - 0.02) / 0.06);
      if (concave <= 0.0) continue;
      float w1 = v1 ? smooth01((dz1 - 0.025) / 0.065) * (1.0 - smooth01((dz1 - 0.28) / 0.40)) : 0.0;
      float w2 = v2 ? smooth01((dz2 - 0.025) / 0.065) * (1.0 - smooth01((dz2 - 0.28) / 0.40)) : 0.0;
      occSum += min(1.0, w1 + w2) * concave;
    }
    if (pairCount > 0.0 && occSum > 0.0) {
      float ao = max(0.68, 1.0 - min(1.0, (occSum / pairCount) * uFovGain) * 0.32);
      if (ao < 0.998) col255 = clamp(floor(col255 * ao + 0.5), 0.0, 255.0);
    }
  }

  outColor = vec4(col255 / 255.0, 1.0);
}
`

export const PRE_FINISH_FRAG = `#version 300 es
precision highp float;
precision highp int;

out vec4 outColor;

uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;
uniform ivec2 uSize;
uniform int uStudioMode;
uniform float uSharpness;
uniform int uGradeEnabled;
uniform float uContrast;
uniform float uHighlights;
uniform float uSaturation;
uniform float uVibrance;
uniform float uDarkLift;
uniform float uActorLightBoost; // 0.22 Night, 0.14 Dusk, 0.0 otherwise
uniform vec4 uActorLightsA[4]; // ownerId, r01, g01, b01
uniform float uActorLightStr[4];
uniform int uActorLightCount;

float clamp01(float x) { return clamp(x, 0.0, 1.0); }
float smooth01(float x) { float t = clamp01(x); return t * t * (3.0 - 2.0 * t); }

bool isNonCastFinite(ivec2 q, float cz, float maxDz) {
  vec2 m = texelFetch(uMetaTex, q, 0).rg;
  if (m.g >= 999.5 && m.g < 1999.5) return false;
  return m.r < 1e8 && abs(m.r - cz) <= maxDz;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 c255 = texelFetch(uColorTex, px, 0).rgb * 255.0;
  vec2 meta = texelFetch(uMetaTex, px, 0).rg;
  float z = meta.r;
  float owner = meta.g;

  if (uStudioMode != 0 && uActorLightBoost > 0.0 && owner >= 999.5 && owner < 1999.5) {
    bool isHairInk = (abs(c255.r - 23.0) < 0.5 && abs(c255.g - 22.0) < 0.5 && abs(c255.b - 39.0) < 0.5);
    float lum = dot(c255, vec3(0.2126, 0.7152, 0.0722)) / 255.0;
    if (!isHairInk && lum > 0.04) {
      for (int i = 0; i < 4; i++) {
        if (i >= uActorLightCount) break;
        if (abs(uActorLightsA[i].x - owner) < 0.5) {
          float str = uActorLightStr[i];
          if (str > 0.0) {
            float lumMask = min(1.0, (lum - 0.04) / 0.24);
            float k = min(0.16, str * uActorLightBoost) * lumMask;
            float roll = lum < 0.35 ? (1.0 - lum / 0.35) : 0.0;
            vec3 lCol = uActorLightsA[i].yzw;
            c255 = min(vec3(255.0), floor(c255 * (1.0 + k * 0.45 * lCol) + 12.0 * k * lCol * roll + 0.5));
          }
          break;
        }
      }
    }
  }

  bool isCast = owner >= 999.5 && owner < 1999.5;
  if (uStudioMode != 0 && uSharpness > 0.0 && !isCast && z < 1e8 &&
      px.x > 0 && px.x < uSize.x - 1 && px.y > 0 && px.y < uSize.y - 1) {
    float maxDz = max(0.25, z * 0.12);
    if (isNonCastFinite(px + ivec2(-1, 0), z, maxDz) &&
        isNonCastFinite(px + ivec2(1, 0), z, maxDz) &&
        isNonCastFinite(px + ivec2(0, -1), z, maxDz) &&
        isNonCastFinite(px + ivec2(0, 1), z, maxDz)) {
      vec3 cL = texelFetch(uColorTex, px + ivec2(-1, 0), 0).rgb * 255.0;
      vec3 cR = texelFetch(uColorTex, px + ivec2(1, 0), 0).rgb * 255.0;
      vec3 cD = texelFetch(uColorTex, px + ivec2(0, -1), 0).rgb * 255.0;
      vec3 cU = texelFetch(uColorTex, px + ivec2(0, 1), 0).rgb * 255.0;
      vec3 avg = (cL + cR + cD + cU) * 0.25;
      c255 = clamp(floor(c255 + uSharpness * (c255 - avg) + 0.5), 0.0, 255.0);
    }
  }

  if (uStudioMode != 0 && uGradeEnabled != 0 && !isCast && z < 1e8) {
    vec3 r = clamp((c255 / 255.0 - 0.5) * uContrast + 0.5 + uDarkLift, 0.0, 1.0);
    float lum = dot(r, vec3(0.2126, 0.7152, 0.0722));
    float hiMul = 1.0 + (uHighlights - 1.0) * smooth01((lum - 0.5) / 0.5);
    r = clamp(r * hiMul, 0.0, 1.0);
    lum = dot(r, vec3(0.2126, 0.7152, 0.0722));
    float sat = max(r.r, max(r.g, r.b)) - min(r.r, min(r.g, r.b));
    float cMul = uSaturation * (1.0 + uVibrance * (1.0 - sat));
    r = clamp(lum + (r - lum) * cMul, 0.0, 1.0);
    c255 = floor(r * 255.0 + 0.5);
  }

  outColor = vec4(c255 / 255.0, 1.0);
}
`

export const OUTLINE_FRAG = `#version 300 es
precision highp float;
precision highp int;

out vec4 outColor;

uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;
uniform ivec2 uSize;
uniform int uEnableOutline;
uniform int uStudioMode;
uniform vec3 uEnvInk255;
uniform vec3 uSilInk255;
uniform vec4 uActorOutline[4]; // ownerId, r255, g255, b255
uniform vec3 uActorRimInk[4]; // r255, g255, b255
uniform int uActorRimCount;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 c255 = texelFetch(uColorTex, px, 0).rgb * 255.0;
  if (uEnableOutline == 0) {
    outColor = vec4(c255 / 255.0, 1.0);
    return;
  }

  vec2 meta = texelFetch(uMetaTex, px, 0).rg;
  float z = meta.r;
  float o = meta.g;

  vec2 mL = px.x > 0 ? texelFetch(uMetaTex, px + ivec2(-1, 0), 0).rg : vec2(1e20, 0.0);
  vec2 mR = px.x < uSize.x - 1 ? texelFetch(uMetaTex, px + ivec2(1, 0), 0).rg : vec2(1e20, 0.0);
  vec2 mUp = px.y < uSize.y - 1 ? texelFetch(uMetaTex, px + ivec2(0, 1), 0).rg : vec2(1e20, 0.0);
  vec2 mDn = px.y > 0 ? texelFetch(uMetaTex, px + ivec2(0, -1), 0).rg : vec2(1e20, 0.0);

  if (uStudioMode == 0) {
    if (o >= 1999.5 && z < 1e8) {
      float fFar = z + max(0.20, z * 0.14);
      bool silEdge =
        (px.x > 0 && mL.r > fFar) || (px.x < uSize.x - 1 && mR.r > fFar) ||
        (px.y < uSize.y - 1 && mUp.r > fFar) || (px.y > 0 && mDn.r > fFar);
      if (!silEdge) {
        float sMin = z - 0.015;
        bool seamEdge =
          (px.x < uSize.x - 1 && mR.g >= 1999.5 && abs(mR.g - o) > 0.5 && mR.r >= sMin) ||
          (px.y > 0 && mDn.g >= 1999.5 && abs(mDn.g - o) > 0.5 && mDn.r >= sMin);
        if (seamEdge) c255 = floor(c255 * 0.7 + vec3(34.0, 35.0, 35.0) * 0.3 + 0.5);
      }
    }
    if (z < 1e8 && px.x > 0 && px.x < uSize.x - 1 && px.y > 0 && px.y < uSize.y - 1) {
      float fFar = z + max(0.20, z * 0.14);
      if (mL.r > fFar || mR.r > fFar || mUp.r > fFar || mDn.r > fFar) {
        c255 = floor(c255 * 0.35 + uEnvInk255 * 0.65 + 0.5);
      }
    }
    outColor = vec4(c255 / 255.0, 1.0);
    return;
  }

  if (o >= 999.5 && o < 1999.5) {
    float farZ = z + max(0.08, z * 0.04);
    bool edge =
      (px.x > 0 && abs(mL.g - o) > 0.5 && mL.r > farZ) ||
      (px.x < uSize.x - 1 && abs(mR.g - o) > 0.5 && mR.r > farZ) ||
      (px.y < uSize.y - 1 && abs(mUp.g - o) > 0.5 && mUp.r > farZ) ||
      (px.y > 0 && abs(mDn.g - o) > 0.5 && mDn.r > farZ);
    if (edge) {
      vec3 outC = vec3(23.0, 22.0, 39.0);
      vec3 rimC = outC;
      for (int i = 0; i < 4; i++) {
        if (i >= uActorRimCount) break;
        if (abs(uActorOutline[i].x - o) < 0.5) {
          outC = uActorOutline[i].yzw;
          rimC = uActorRimInk[i];
          break;
        }
      }
      bool useRim = px.x < uSize.x - 1 && abs(mR.g - o) > 0.5 && mR.r > z + 0.08 && !(mR.g >= 999.5 && mR.g < 1999.5);
      c255 = useRim ? rimC : outC;
    }
  } else if (o >= 1999.5) {
    if (z < 1e8) {
      float silFar = z + max(0.16, z * 0.075);
      bool silEdge =
        (px.x > 0 && abs(mL.g - o) > 0.5 && mL.r > silFar) ||
        (px.x < uSize.x - 1 && abs(mR.g - o) > 0.5 && mR.r > silFar) ||
        (px.y < uSize.y - 1 && abs(mUp.g - o) > 0.5 && mUp.r > silFar) ||
        (px.y > 0 && abs(mDn.g - o) > 0.5 && mDn.r > silFar);
      if (silEdge) {
        c255 = floor(c255 * 0.38 + uSilInk255 * 0.62 + 0.5);
      } else {
        float seamMinZ = z - 0.015;
        bool seamEdge =
          (px.x < uSize.x - 1 && mR.g >= 1999.5 && abs(mR.g - o) > 0.5 && mR.r >= seamMinZ) ||
          (px.y > 0 && mDn.g >= 1999.5 && abs(mDn.g - o) > 0.5 && mDn.r >= seamMinZ);
        if (seamEdge) {
          c255 = floor(c255 * 0.68 + uSilInk255 * 0.32 + 0.5);
        } else if (px.y > 0 && mDn.g < -0.5 && abs(mDn.r - z) < 0.06) {
          c255 = floor(c255 * 0.84 + uSilInk255 * 0.16 + 0.5);
        }
      }
    }
  } else if (z < 1e8) {
    float farZ = z + max(0.55, z * 0.22);
    bool edge =
      (px.x > 0 && mL.r > farZ) ||
      (px.x < uSize.x - 1 && mR.r > farZ) ||
      (px.y < uSize.y - 1 && mUp.r > farZ) ||
      (px.y > 0 && mDn.r > farZ);
    if (edge) {
      c255 = floor(c255 * 0.5 + uEnvInk255 * 0.5 + 0.5);
    } else if (px.y < uSize.y - 1 && mUp.g >= 1999.5 && abs(mUp.r - z) < 0.06) {
      c255 = floor(c255 * 0.86 + uSilInk255 * 0.14 + 0.5);
    }
  }

  outColor = vec4(c255 / 255.0, 1.0);
}
`

export const BLOOM_EXTRACT_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec2 meta = texelFetch(uMetaTex, px, 0).rg;
  if (meta.r >= 1e8 || (meta.g >= 999.5 && meta.g < 1999.5)) {
    outColor = vec4(0.0);
    return;
  }
  vec3 c = texelFetch(uColorTex, px, 0).rgb;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float white = clamp((luma - 0.94) / 0.06, 0.0, 1.0);
  float warm = clamp(((c.r - c.b) - 0.36) / 0.64, 0.0, 1.0) * max(c.r, c.g);
  outColor = vec4(c * max(white, warm), 1.0);
}
`

export const BLOOM_BLUR_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;
uniform sampler2D uTex;
uniform ivec2 uDir;
uniform ivec2 uSize;
uniform int uRadius; // 2 or 4
uniform float uKernel[9];

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  for (int k = -4; k <= 4; k++) {
    if (k < -uRadius || k > uRadius) continue;
    ivec2 sp = clamp(px + uDir * k, ivec2(0), uSize - 1);
    acc += texelFetch(uTex, sp, 0).rgb * uKernel[k + uRadius];
  }
  outColor = vec4(acc, 1.0);
}
`

export const QUANTIZE_PRESENT_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;

uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;
uniform sampler2D uBloomTex;
uniform sampler2D uPaletteLut;
uniform ivec2 uSize;
uniform int uStudioMode;
uniform int uBloomMode; // 0=off, 1=duel, 2=optical
uniform float uBloomGain;
uniform float uErrThreshold;
uniform int uUsePrologueDither;

const float BAYER4[16] = float[16](
  -7.0, 1.0, -5.0, 3.0,
  5.0, -3.0, 7.0, -1.0,
  -4.0, 4.0, -6.0, 2.0,
  8.0, 0.0, 6.0, -2.0
);

vec3 sampleLut(vec3 c255) {
  ivec3 b3 = ivec3(clamp(floor(c255 * (63.0 / 255.0) + 0.5), 0.0, 63.0));
  int tx = b3.b & 7;
  int ty = b3.b >> 3;
  return texelFetch(uPaletteLut, ivec2((tx << 6) | b3.r, (ty << 6) | b3.g), 0).rgb * 255.0;
}

float smooth01(float x) { float t = clamp(x, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 c255 = texelFetch(uColorTex, px, 0).rgb * 255.0;
  vec2 meta = texelFetch(uMetaTex, px, 0).rg;
  bool isCast = meta.g >= 999.5 && meta.g < 1999.5;
  vec3 bloom255 = uBloomMode != 0 && !isCast ? texelFetch(uBloomTex, px, 0).rgb * 255.0 * uBloomGain : vec3(0.0);

  if (uStudioMode == 0) {
    outColor = vec4(sampleLut(c255) / 255.0, 1.0);
    return;
  }

  if (uBloomMode == 1) {
    c255 = clamp(floor(c255 + bloom255 + 0.5), 0.0, 255.0);
  }

  vec3 q = sampleLut(c255);
  if (meta.g < 999.5 && meta.r < 1e8) {
    vec3 d = c255 - q;
    float err = 2.0 * d.r * d.r + 3.0 * d.g * d.g + d.b * d.b;
    if (err > uErrThreshold) {
      int bx = px.x & 3;
      int by = (uSize.y - 1 - px.y) & 3;
      float bVal = BAYER4[(by << 2) | bx];
      if (uUsePrologueDither != 0) {
        float lum = dot(c255, vec3(0.2126, 0.7152, 0.0722)) / 255.0;
        float st = smooth01((lum - 0.05) / 0.11);
        float ls = 1.0 - 0.42 * lum;
        float dith = bVal * 0.3 * st * ls;
        if (dith != 0.0) {
          q = sampleLut(clamp(floor(c255 + dith + 0.5), 0.0, 255.0));
        }
      } else {
        q = sampleLut(clamp(floor(c255 + bVal * 0.28), 0.0, 255.0));
      }
    }
  }

  if (uBloomMode == 2) {
    q = clamp(floor(q + bloom255 + 0.5), 0.0, 255.0);
  }

  outColor = vec4(q / 255.0, 1.0);
}
`

export const HAIR_CARD_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec2 aUv;

uniform mat4 uHeadMat;
uniform mat4 uViewMat;
uniform mat4 uProjMat;

out vec3 vNorm;
out vec2 vUv;
out float vLinearZ;
out vec3 vWorldPos;

void main() {
  vec4 wp = uHeadMat * vec4(aPos, 1.0);
  vNorm = normalize(mat3(uHeadMat) * aNorm);
  vUv = aUv;
  vWorldPos = wp.xyz;
  vec4 cp = uViewMat * wp;
  vLinearZ = cp.z;
  gl_Position = uProjMat * cp;
}
`

export const HAIR_CARD_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec3 vNorm;
in vec2 vUv;
in float vLinearZ;
in vec3 vWorldPos;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outMeta;

uniform sampler2D uCardTex;
uniform sampler2D uSceneMeta;
uniform ivec2 uSize;
uniform int uAlphaPass; // 0 = core >= 0.85 (opaque write depth), 1 = soft tips 44/255..0.85
uniform int uMaterialKind; // 0=hair, 1=eye
uniform float uOwnerId;
uniform vec3 uCamEye;
uniform int uApplySceneLights;
uniform int uActorInside;
uniform float uHaze;
uniform vec3 uBgColor;

uniform int uLampsActive;
uniform int uLampLook;
uniform vec4 uLampParams; // key, fill, rim, amount
uniform vec3 uLampLightDir;
uniform vec3 uLampViewDir;
uniform vec3 uLampFillTint;
uniform vec3 uLampKeyTint;
uniform vec3 uLampEdgeTint;

${COMMON_GLSL_HELPERS}
${OCCLUSION_AND_LIGHTS_GLSL}

void main() {
  if (vLinearZ <= 0.03) discard;
  ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), uSize - 1);
  float sceneZ = texelFetch(uSceneMeta, px, 0).r;
  if (vLinearZ >= sceneZ) discard;

  vec4 tex = texture(uCardTex, clamp(vUv, 0.0, 0.999));
  float alpha = tex.a;
  if (alpha < 44.0 / 255.0) discard;
  if (uAlphaPass == 0 && alpha < 0.85) discard;
  if (uAlphaPass == 1 && alpha >= 0.85) discard;

  vec3 N = normalize(vNorm);
  vec3 tex255 = tex.rgb * 255.0;
  float n = dot(uSunDir, N);
  bool isHair = uMaterialKind == 0;
  float sunVis = 1.0;
  if (isHair && uApplySceneLights != 0 && uActorInside == 0 && uShadowValid != 0 && uWeatherFlags.y < 0.5 && uWeatherFlags.z < 0.5) {
    sunVis = sampleSunShadowGl(vWorldPos, N);
  }
  float sunShadowMul = mix(0.35, 1.0, sunVis);

  vec3 rgb;
  if (uLampsActive != 0) {
    float keyW = uLampParams.x;
    float fillW = uLampParams.y;
    float rimW = uLampParams.z;
    float amt = uLampParams.w;
    if (!isHair) {
      float g = 0.79 + 0.17 * fillW + 0.12 * keyW * clamp01((n + 0.22) / 1.22);
      rgb = clamp(floor(tex255 * g + 0.5), 0.0, 255.0);
    } else {
      float diff = clamp01((n + 0.22) / 1.22);
      vec3 rimVec = normalize(vec3(-uLampLightDir.x, 0.46, -0.55));
      float facing = clamp01(1.0 - abs(dot(N, uLampViewDir)));
      float back = clamp01(dot(N, rimVec));
      float edge = rimW * facing * facing * back;
      float d2 = diff * diff;
      float skyL = 0.11 + fillW * (0.84 + 0.12 * N.y);
      float directL = keyW * diff * 0.92 * sunShadowMul;
      float specL = keyW * d2 * d2 * 22.0 * sunShadowMul;
      float stripL = (uLampLook == 3 ? rimW * facing * back : edge) * 0.74;
      rgb = clamp(floor(tex255 * skyL * uLampFillTint + (tex255 * directL + specL) * uLampKeyTint + stripL * uLampEdgeTint + 0.5), 0.0, 255.0);
      if (amt < 1.0) {
        float ls = n < -0.16 ? 0.6 : (n < 0.18 ? 0.79 : (n < 0.52 ? 1.0 : (n < 0.78 ? 1.16 : 1.28)));
        ls = mix(min(ls, 0.79), ls, sunShadowMul);
        float hi = (n > 0.78 ? 10.0 : (n > 0.52 ? 4.0 : 0.0)) * sunShadowMul;
        float cl = n < 0.18 ? 6.0 : 0.0;
        vec3 baseC = clamp(floor(tex255 * ls + vec3(hi * 1.22, hi, hi + cl) + 0.5), 0.0, 255.0);
        rgb = floor(mix(baseC, rgb, amt) + 0.5);
      }
    }
  } else {
    float ls = n < -0.16 ? 0.6 : (n < 0.18 ? 0.79 : (n < 0.52 ? 1.0 : (n < 0.78 ? 1.16 : 1.28)));
    if (isHair) ls = mix(min(ls, 0.79), ls, sunShadowMul);
    float hi = (n > 0.78 ? 10.0 : (n > 0.52 ? 4.0 : 0.0)) * (isHair ? sunShadowMul : 1.0);
    float cl = n < 0.18 ? 6.0 : 0.0;
    rgb = clamp(floor(tex255 * ls + vec3(hi * 1.22, hi, hi + cl) + 0.5), 0.0, 255.0);
  }
  if (isHair && uApplySceneLights != 0) {
    vec3 camDelta = uCamEye - vWorldPos;
    vec3 V = dot(camDelta, camDelta) > 1e-6 ? normalize(camDelta) : vec3(0.0, 0.0, 1.0);
    vec3 slSpec = vec3(0.0);
    vec3 slDiff = evalCastSceneLightsGl(vWorldPos, N, V, uActorInside != 0, true, 0.28, slSpec);
    rgb = clamp(rgb + ((tex255 / 255.0) * 0.70 + 0.30) * slDiff * 0.85 + slSpec * 0.85, 0.0, 255.0);
  }

  float fog = min(0.9, uHaze * max(0.0, vLinearZ - 3.0));
  rgb = mix(rgb, uBgColor, fog);

  float outA = uAlphaPass == 0 ? 1.0 : alpha;
  outColor = vec4((rgb / 255.0) * outA, outA);
  outMeta = vec4(vLinearZ, uOwnerId, 0.0, 1.0);
}
`

export const HAIR_COMPOSITE_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;

uniform sampler2D uBaseTex;
uniform sampler2D uSceneMeta;
uniform sampler2D uHairColTex;
uniform sampler2D uHairMetaTex;
uniform sampler2D uPaletteLut;
uniform ivec2 uSize;
uniform int uEnableOutline;
uniform float uMixAmount;
uniform vec4 uActorOutline[4]; // ownerId, r255, g255, b255
uniform vec3 uActorHairRim[4]; // r255, g255, b255
uniform int uActorCount;

vec3 sampleLut(vec3 c255) {
  ivec3 b3 = ivec3(clamp(floor(c255 * (63.0 / 255.0) + 0.5), 0.0, 63.0));
  int tx = b3.b & 7;
  int ty = b3.b >> 3;
  return texelFetch(uPaletteLut, ivec2((tx << 6) | b3.r, (ty << 6) | b3.g), 0).rgb * 255.0;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 dst255 = texelFetch(uBaseTex, px, 0).rgb * 255.0;
  vec4 hair = texelFetch(uHairColTex, px, 0);
  float cov = clamp(hair.a, 0.0, 1.0);
  if (cov <= 0.002) {
    outColor = vec4(dst255 / 255.0, 1.0);
    return;
  }

  vec2 hMeta = texelFetch(uHairMetaTex, px, 0).rg;
  vec2 sMeta = texelFetch(uSceneMeta, px, 0).rg;
  float zVal = hMeta.r < 1e8 ? hMeta.r : sMeta.r;
  float o = hMeta.r < 1e8 ? hMeta.g : sMeta.g;

  vec3 comp255 = clamp(floor(hair.rgb * 255.0 + (1.0 - cov) * dst255 + 0.5), 0.0, 255.0);
  vec3 ink = sampleLut(comp255);
  vec3 q = uMixAmount < 1.0 ? floor(mix(comp255, ink, uMixAmount) + 0.5) : ink;

  if (uEnableOutline != 0 && o >= 999.5 && o < 1999.5) {
    float weight = 1.0 - cov;
    if (weight < 0.14) {
      float farZ = zVal + max(0.08, 0.08 * zVal);
      float zL = px.x > 0 ? min(texelFetch(uSceneMeta, px + ivec2(-1, 0), 0).r, texelFetch(uHairMetaTex, px + ivec2(-1, 0), 0).r) : 1e20;
      float zR = px.x < uSize.x - 1 ? min(texelFetch(uSceneMeta, px + ivec2(1, 0), 0).r, texelFetch(uHairMetaTex, px + ivec2(1, 0), 0).r) : 1e20;
      float zU = px.y < uSize.y - 1 ? min(texelFetch(uSceneMeta, px + ivec2(0, 1), 0).r, texelFetch(uHairMetaTex, px + ivec2(0, 1), 0).r) : 1e20;
      float zD = px.y > 0 ? min(texelFetch(uSceneMeta, px + ivec2(0, -1), 0).r, texelFetch(uHairMetaTex, px + ivec2(0, -1), 0).r) : 1e20;
      bool border = zU > farZ || zD > farZ || zL > farZ || zR > farZ;
      if (border) {
        float oL = px.x > 0 ? (texelFetch(uHairColTex, px + ivec2(-1, 0), 0).a > 0.002 ? texelFetch(uHairMetaTex, px + ivec2(-1, 0), 0).g : texelFetch(uSceneMeta, px + ivec2(-1, 0), 0).g) : o;
        float oR = px.x < uSize.x - 1 ? (texelFetch(uHairColTex, px + ivec2(1, 0), 0).a > 0.002 ? texelFetch(uHairMetaTex, px + ivec2(1, 0), 0).g : texelFetch(uSceneMeta, px + ivec2(1, 0), 0).g) : o;
        float oU = px.y < uSize.y - 1 ? (texelFetch(uHairColTex, px + ivec2(0, 1), 0).a > 0.002 ? texelFetch(uHairMetaTex, px + ivec2(0, 1), 0).g : texelFetch(uSceneMeta, px + ivec2(0, 1), 0).g) : o;
        float oD = px.y > 0 ? (texelFetch(uHairColTex, px + ivec2(0, -1), 0).a > 0.002 ? texelFetch(uHairMetaTex, px + ivec2(0, -1), 0).g : texelFetch(uSceneMeta, px + ivec2(0, -1), 0).g) : o;
        vec3 outC = vec3(23.0, 22.0, 39.0);
        vec3 hairC = vec3(72.0, 128.0, 179.0);
        for (int i = 0; i < 4; i++) {
          if (i >= uActorCount) break;
          if (abs(uActorOutline[i].x - o) < 0.5) {
            outC = uActorOutline[i].yzw;
            hairC = uActorHairRim[i];
            break;
          }
        }
        bool solid = abs(oL - o) < 0.5 && abs(oD - o) < 0.5 && abs(oU - o) < 0.5;
        bool openRight = px.x < uSize.x - 1 && oR < 999.5;
        if (solid && openRight) q = hairC;
        else if ((abs(oL - o) < 0.5 || abs(oR - o) < 0.5) && (abs(oU - o) < 0.5 || abs(oD - o) < 0.5)) q = outC;
      }
    }
  }

  outColor = vec4(q / 255.0, 1.0);
}
`
