import type { QrCode } from "../../src/qr.ts";

export interface QrPhysicalLayoutInput {
  /** Number of QR data modules per side (qr.size, e.g. 21 for V1 .. 177 for V40). */
  modules: number;
  /** Quiet-zone width in modules on each side (standard QR is 4). */
  border: number;
  /** Available horizontal space in physical device pixels. */
  availPhysW: number;
  /** Optional available vertical space in physical device pixels (e.g. viewport-fitted modal). */
  availPhysH?: number;
  /** Current device pixel ratio (`window.devicePixelRatio`, must be > 0). */
  dpr: number;
}

export interface QrPhysicalLayout {
  /** Total square grid side in modules, including quiet zones (`modules + 2 * border`). */
  gridModules: number;
  /** Exact integer physical device pixels per QR module (`0` when sub-pixel fallback is required). */
  pxPerModule: number;
  /** Exact rendered side length in physical device pixels (`pxPerModule * gridModules`, or `0` in fallback). */
  physicalPx: number;
  /** Exact CSS pixel side length (`physicalPx / dpr`, or `0` in fallback). */
  cssPx: number;
  /** True when `pxPerModule >= 1` and exact integer physical pixel rendering is used. */
  isIntegerSnapped: boolean;
  /** True when available physical pixels are fewer than `gridModules` (must use smooth vector SVG). */
  isSubPixelFallback: boolean;
}

export interface SubpixelShiftInput {
  /** Untransformed left coordinate of the element in CSS pixels. */
  leftCss: number;
  /** Untransformed top coordinate of the element in CSS pixels. */
  topCss: number;
  /** Current device pixel ratio (`window.devicePixelRatio`, must be > 0). */
  dpr: number;
}

export interface SubpixelShift {
  /** Horizontal CSS-pixel translation to land on an exact integer physical device pixel. */
  shiftXCss: number;
  /** Vertical CSS-pixel translation to land on an exact integer physical device pixel. */
  shiftYCss: number;
}

export interface QrCanvas2DContextLike {
  imageSmoothingEnabled: boolean;
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
}

export interface QrCanvasLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): QrCanvas2DContextLike | null;
}

/**
 * Tiny tolerance to prevent IEEE-754 float round-trip drift (e.g. `(314 / 1.5) * 1.5`)
 * from flooring an exact integer down by 1 physical pixel, while never rounding up
 * an actually fractional measurement (like `313.9`).
 */
const FLOAT_FLOOR_EPS = 1e-6;

/**
 * Resolve available physical device pixels from a CSS box width and optional
 * `ResizeObserverEntry.devicePixelContentBoxSize[0].inlineSize`.
 *
 * Uses exact `devicePixelContentBoxSize` when it agrees with `rectW * dpr` (native displays
 * and real browser zoom), and cleanly falls back to `Math.floor(rectW * dpr + 1e-6)` when
 * DevTools or headless emulation reports unscaled OS pixels in `devicePixelContentBoxSize`.
 */
export function resolveAvailPhysWidth(
  rectW: number,
  dpr: number,
  dpInlineSize?: number,
): number {
  if (!Number.isFinite(dpr) || dpr <= 0) return 0;
  const scaled = Number.isFinite(rectW) && rectW > 0 ? rectW * dpr : 0;
  if (
    dpInlineSize !== undefined &&
    Number.isFinite(dpInlineSize) &&
    dpInlineSize > 0 &&
    (scaled <= 0 || Math.abs(dpInlineSize - scaled) <= 1.5)
  ) {
    return Math.floor(dpInlineSize + FLOAT_FLOOR_EPS);
  }
  return scaled > 0 ? Math.floor(scaled + FLOAT_FLOOR_EPS) : 0;
}

/**
 * Round a CSS length up to the next 1/64-px Blink `LayoutUnit` boundary when `physicalPx / dpr`
 * is not an exact multiple of 1/64 px. Prevents Blink from truncating `physicalPx / dpr` down
 * by up to 1/64 CSS px and rasterizing a `physicalPx` canvas into `physicalPx - 1` device pixels.
 */
/**
 * Build the CSS `transform` string for a canvas whose CSS box is laid out at exact integer
 * `physicalPx × physicalPx` and scaled down by `1 / dpr` around `transform-origin: 0 0`.
 *
 * Because Blink's `ToPixelSnappedRect` rounds layout boxes to integer CSS pixels before DPR
 * scaling (which otherwise stretches or drops ±1 device pixel whenever `physicalPx / dpr` is
 * non-integer, such as odd `physicalPx` at 2× or any non-multiple of 4 at 1.25×), laying the
 * canvas out at integer `physicalPx` and applying `scale(1 / dpr)` cancels `scale(dpr)` in the
 * compositor to an exact 1:1 device-pixel identity blit across every DPR.
 */
export function buildCanvasTransform({
  shiftXCss,
  shiftYCss,
  dpr,
}: {
  shiftXCss: number;
  shiftYCss: number;
  dpr: number;
}): string {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const hasShift = Math.abs(shiftXCss) > 1e-9 || Math.abs(shiftYCss) > 1e-9;
  const hasScale = Math.abs(safeDpr - 1) > 1e-9;
  if (!hasShift && !hasScale) return "";
  const parts: string[] = [];
  if (hasShift) parts.push(`translate(${shiftXCss}px, ${shiftYCss}px)`);
  if (hasScale) parts.push(`scale(${1 / safeDpr})`);
  return parts.join(" ");
}

/**
 * Compute the largest exact integer physical-device-pixel layout for a QR code
 * that fits strictly within the available physical width (and optional height).
 *
 * When `availPhys < gridModules`, returns a sub-pixel fallback layout (`pxPerModule = 0`)
 * so callers switch to smooth vector `<svg shape-rendering="auto">` instead of overflowing
 * or dropping rows/columns.
 */
export function computeQrPhysicalLayout({
  modules,
  border,
  availPhysW,
  availPhysH,
  dpr,
}: QrPhysicalLayoutInput): QrPhysicalLayout {
  const safeModules = Number.isFinite(modules) && modules > 0 ? Math.floor(modules) : 0;
  const safeBorder = Number.isFinite(border) && border >= 0 ? Math.floor(border) : 0;
  const gridModules = safeModules + 2 * safeBorder;

  if (
    safeModules <= 0 ||
    gridModules <= 0 ||
    !Number.isFinite(dpr) ||
    dpr <= 0 ||
    !Number.isFinite(availPhysW) ||
    availPhysW <= 0
  ) {
    return {
      gridModules,
      pxPerModule: 0,
      physicalPx: 0,
      cssPx: 0,
      isIntegerSnapped: false,
      isSubPixelFallback: true,
    };
  }

  let availPhys = availPhysW;
  if (availPhysH !== undefined) {
    if (!Number.isFinite(availPhysH) || availPhysH <= 0) {
      return {
        gridModules,
        pxPerModule: 0,
        physicalPx: 0,
        cssPx: 0,
        isIntegerSnapped: false,
        isSubPixelFallback: true,
      };
    }
    availPhys = Math.min(availPhys, availPhysH);
  }

  const availPhysInt = Math.floor(availPhys + FLOAT_FLOOR_EPS);
  if (availPhysInt < gridModules) {
    return {
      gridModules,
      pxPerModule: 0,
      physicalPx: 0,
      cssPx: 0,
      isIntegerSnapped: false,
      isSubPixelFallback: true,
    };
  }

  const pxPerModule = Math.floor(availPhysInt / gridModules);
  const physicalPx = pxPerModule * gridModules;
  const cssPx = physicalPx / dpr;

  return {
    gridModules,
    pxPerModule,
    physicalPx,
    cssPx,
    isIntegerSnapped: true,
    isSubPixelFallback: false,
  };
}

/**
 * Compute the minimal CSS-pixel translation (`|shift| <= 0.5 / dpr`) that snaps an element's
 * origin `(leftCss, topCss)` onto exact integer physical device pixels
 * `(Math.round(leftCss * dpr), Math.round(topCss * dpr))`.
 */
export function computeSubpixelShift({ leftCss, topCss, dpr }: SubpixelShiftInput): SubpixelShift {
  if (!Number.isFinite(dpr) || dpr <= 0 || !Number.isFinite(leftCss) || !Number.isFinite(topCss)) {
    return { shiftXCss: 0, shiftYCss: 0 };
  }
  const snappedLeft = Math.round(leftCss * dpr) / dpr;
  const snappedTop = Math.round(topCss * dpr) / dpr;
  const rawX = snappedLeft - leftCss;
  const rawY = snappedTop - topCss;
  return {
    shiftXCss: Math.abs(rawX) < 1e-9 ? 0 : rawX,
    shiftYCss: Math.abs(rawY) < 1e-9 ? 0 : rawY,
  };
}

/**
 * Render a QR code directly to a 2D canvas at an exact integer physical pixel multiple
 * (`pxPerModule` device pixels per module), pure black `#000000` on pure white `#ffffff`,
 * with `imageSmoothingEnabled = false` and horizontal run-length merging.
 */
export function drawQrToCanvas(
  canvas: QrCanvasLike,
  qr: QrCode,
  border: number,
  pxPerModule: number,
): void {
  const k = Math.max(1, Math.floor(pxPerModule));
  const safeBorder = Math.max(0, Math.floor(border));
  const n = qr.size;
  const gridModules = n + 2 * safeBorder;
  const physicalPx = gridModules * k;

  if (canvas.width !== physicalPx) canvas.width = physicalPx;
  if (canvas.height !== physicalPx) canvas.height = physicalPx;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, physicalPx, physicalPx);

  ctx.fillStyle = "#000000";
  for (let y = 0; y < n; y++) {
    const row = qr.modules[y]!;
    let x = 0;
    while (x < n) {
      if (!row[x]) {
        x++;
        continue;
      }
      const x0 = x;
      while (x < n && row[x]) x++;
      ctx.fillRect((x0 + safeBorder) * k, (y + safeBorder) * k, (x - x0) * k, k);
    }
  }
}
