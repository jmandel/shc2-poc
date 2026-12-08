import { describe, expect, test } from "bun:test";
import { encodeQr } from "../../src/qr.ts";
import {
  buildCanvasTransform,
  computeQrPhysicalLayout,
  computeSubpixelShift,
  drawQrToCanvas,
  resolveAvailPhysWidth,
  type QrCanvas2DContextLike,
  type QrCanvasLike,
} from "./qr-layout.ts";

const DPRS = [0.5, 0.67, 0.75, 0.8, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
const KEY_VERSIONS = [1, 13, 17, 22, 33, 40] as const;
const versionModules = (v: number) => 4 * v + 17;

describe("computeQrPhysicalLayout", () => {
  test("computes exact largest integer multiple across all DPRs and QR versions V1..V40", () => {
    const cssWidths = [160, 240, 320, 360, 520, 720];

    for (const dpr of DPRS) {
      for (const v of KEY_VERSIONS) {
        const modules = versionModules(v);
        const border = 4;
        const grid = modules + 2 * border;

        for (const cssW of cssWidths) {
          const availPhysW = Math.floor(cssW * dpr);
          const layout = computeQrPhysicalLayout({ modules, border, availPhysW, dpr });

          expect(layout.gridModules).toBe(grid);

          if (availPhysW < grid) {
            expect(layout.isIntegerSnapped).toBe(false);
            expect(layout.isSubPixelFallback).toBe(true);
            expect(layout.pxPerModule).toBe(0);
            expect(layout.physicalPx).toBe(0);
            expect(layout.cssPx).toBe(0);
          } else {
            expect(layout.isIntegerSnapped).toBe(true);
            expect(layout.isSubPixelFallback).toBe(false);
            expect(Number.isInteger(layout.pxPerModule)).toBe(true);
            expect(layout.pxPerModule).toBeGreaterThanOrEqual(1);
            expect(layout.physicalPx).toBe(layout.pxPerModule * grid);
            // Must fit strictly inside available physical pixels
            expect(layout.physicalPx).toBeLessThanOrEqual(availPhysW);
            // Must be the LARGEST integer multiple that fits
            expect((layout.pxPerModule + 1) * grid).toBeGreaterThan(availPhysW);
            // CSS width converts back to exact physicalPx
            expect(layout.cssPx * dpr).toBeCloseTo(layout.physicalPx, 9);
            expect(layout.cssPx).toBeLessThanOrEqual(availPhysW / dpr + 1e-9);
          }
        }
      }
    }
  });

  test("handles every QR version V1..V40 at boundary availPhys = grid - 1, grid, and 2*grid", () => {
    for (let v = 1; v <= 40; v++) {
      const modules = versionModules(v);
      const grid = modules + 8;

      const below = computeQrPhysicalLayout({ modules, border: 4, availPhysW: grid - 1, dpr: 1 });
      expect(below.isSubPixelFallback).toBe(true);
      expect(below.pxPerModule).toBe(0);

      const exact1 = computeQrPhysicalLayout({ modules, border: 4, availPhysW: grid, dpr: 1 });
      expect(exact1.isIntegerSnapped).toBe(true);
      expect(exact1.pxPerModule).toBe(1);
      expect(exact1.physicalPx).toBe(grid);
      expect(exact1.cssPx).toBe(grid);

      const exact2 = computeQrPhysicalLayout({ modules, border: 4, availPhysW: 2 * grid, dpr: 2 });
      expect(exact2.isIntegerSnapped).toBe(true);
      expect(exact2.pxPerModule).toBe(2);
      expect(exact2.physicalPx).toBe(2 * grid);
      expect(exact2.cssPx).toBe(grid);
    }
  });

  test("respects tightest constraint between availPhysW and availPhysH (modal / viewport cap)", () => {
    // V33: 149 modules + 8 quiet zone = 157 gridModules
    const modules = versionModules(33);
    expect(modules).toBe(149);

    // Wide modal (720 CSS px @ 1x = 720 phys) but height limited to 500 phys -> k = floor(500 / 157) = 3 (471px)
    const heightBound = computeQrPhysicalLayout({
      modules,
      border: 4,
      availPhysW: 720,
      availPhysH: 500,
      dpr: 1,
    });
    expect(heightBound.pxPerModule).toBe(3);
    expect(heightBound.physicalPx).toBe(471);
    expect(heightBound.cssPx).toBe(471);

    // Tall phone (320 CSS px @ 2x = 640 phys wide, 1200 phys tall) -> width bound k = floor(640 / 157) = 4 (628px)
    const widthBound = computeQrPhysicalLayout({
      modules,
      border: 4,
      availPhysW: 640,
      availPhysH: 1200,
      dpr: 2,
    });
    expect(widthBound.pxPerModule).toBe(4);
    expect(widthBound.physicalPx).toBe(628);
    expect(widthBound.cssPx).toBe(314);

    // Extreme height pinch triggers clean sub-pixel fallback
    const pinched = computeQrPhysicalLayout({
      modules,
      border: 4,
      availPhysW: 720,
      availPhysH: 120,
      dpr: 1,
    });
    expect(pinched.isSubPixelFallback).toBe(true);
    expect(pinched.isIntegerSnapped).toBe(false);
  });

  test("desktop inline cardqr-stage (328px @ 1x) achieves k=2 (314px) for V33", () => {
    const layout = computeQrPhysicalLayout({
      modules: versionModules(33),
      border: 4,
      availPhysW: 328,
      dpr: 1,
    });
    expect(layout.gridModules).toBe(157);
    expect(layout.pxPerModule).toBe(2);
    expect(layout.physicalPx).toBe(314);
    expect(layout.cssPx).toBe(314);
  });

  test("absorbs IEEE-754 round-trip drift without flooring down an exact integer", () => {
    // e.g. (314 / 1.5) * 1.5 or slightly under due to floating point multiplication
    const layout = computeQrPhysicalLayout({
      modules: versionModules(33),
      border: 4,
      availPhysW: 314 - 1e-10,
      dpr: 1.5,
    });
    expect(layout.pxPerModule).toBe(2);
    expect(layout.physicalPx).toBe(314);

    // Genuine fractional under-size (313.99) MUST still floor to 313 -> k = 1
    const smaller = computeQrPhysicalLayout({
      modules: versionModules(33),
      border: 4,
      availPhysW: 313.99,
      dpr: 1.5,
    });
    expect(smaller.pxPerModule).toBe(1);
    expect(smaller.physicalPx).toBe(157);
  });

  test("returns safe sub-pixel fallback on zero, negative, or non-finite inputs", () => {
    for (const bad of [
      { modules: 69, border: 4, availPhysW: 0, dpr: 1 },
      { modules: 69, border: 4, availPhysW: -50, dpr: 1 },
      { modules: 69, border: 4, availPhysW: Number.NaN, dpr: 1 },
      { modules: 69, border: 4, availPhysW: 300, availPhysH: 0, dpr: 1 },
      { modules: 69, border: 4, availPhysW: 300, dpr: 0 },
      { modules: 0, border: 4, availPhysW: 300, dpr: 1 },
    ]) {
      const r = computeQrPhysicalLayout(bad);
      expect(r.isSubPixelFallback).toBe(true);
      expect(r.isIntegerSnapped).toBe(false);
      expect(r.pxPerModule).toBe(0);
    }
  });
});

describe("computeSubpixelShift", () => {
  test("snaps arbitrary CSS coordinates onto exact integer physical device pixels across all DPRs", () => {
    const coords = [0, 0.1, 0.3333333, 12.5, 47.7, 100.25, 213.8125, 511.99, -4.3];

    for (const dpr of DPRS) {
      for (const leftCss of coords) {
        for (const topCss of [0, 19.333, 142.6]) {
          const { shiftXCss, shiftYCss } = computeSubpixelShift({ leftCss, topCss, dpr });

          // Shift magnitude is at most half a physical device pixel
          expect(Math.abs(shiftXCss)).toBeLessThanOrEqual(0.5 / dpr + 1e-9);
          expect(Math.abs(shiftYCss)).toBeLessThanOrEqual(0.5 / dpr + 1e-9);

          // Shifted coordinates land on exact integer device pixels
          const physX = (leftCss + shiftXCss) * dpr;
          const physY = (topCss + shiftYCss) * dpr;
          expect(Math.abs(physX - Math.round(physX))).toBeLessThan(1e-9);
          expect(Math.abs(physY - Math.round(physY))).toBeLessThan(1e-9);

          // Idempotent: re-snapping the snapped coordinates yields 0 shift
          const second = computeSubpixelShift({
            leftCss: leftCss + shiftXCss,
            topCss: topCss + shiftYCss,
            dpr,
          });
          expect(second.shiftXCss).toBe(0);
          expect(second.shiftYCss).toBe(0);
        }
      }
    }
  });

  test("returns zero shift on invalid inputs", () => {
    expect(computeSubpixelShift({ leftCss: 10.5, topCss: 20.5, dpr: 0 })).toEqual({
      shiftXCss: 0,
      shiftYCss: 0,
    });
    expect(computeSubpixelShift({ leftCss: Number.NaN, topCss: 10, dpr: 1.5 })).toEqual({
      shiftXCss: 0,
      shiftYCss: 0,
    });
  });
});

describe("drawQrToCanvas", () => {
  test("paints exact integer-scaled pixel bitmap with white quiet zone and exact 1:1:3:1:1 finder runs", () => {
    const qr = encodeQr([{ mode: "byte", data: "https://lab.smarthealth.cards/#shc2:/1234567890" }], {
      ecLevel: "L",
    });
    const border = 4;
    const k = 3;
    const grid = qr.size + 2 * border;
    const side = grid * k;

    // Minimal in-memory monochrome rasterizer backed by Uint8Array
    const pixels = new Uint8Array(side * side); // 0 = unset, 1 = black, 255 = white
    const ctx: QrCanvas2DContextLike = {
      imageSmoothingEnabled: true,
      fillStyle: "",
      fillRect(x: number, y: number, w: number, h: number) {
        const val = this.fillStyle === "#000000" ? 1 : 255;
        for (let py = y; py < y + h; py++) {
          for (let px = x; px < x + w; px++) {
            pixels[py * side + px] = val;
          }
        }
      },
    };
    const fakeCanvas: QrCanvasLike = {
      width: 0,
      height: 0,
      getContext: () => ctx,
    };

    drawQrToCanvas(fakeCanvas, qr, border, k);

    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(fakeCanvas.width).toBe(side);
    expect(fakeCanvas.height).toBe(side);

    // Every quiet-zone border pixel must be pure white (255)
    for (let y = 0; y < border * k; y++) {
      for (let x = 0; x < side; x++) {
        expect(pixels[y * side + x]).toBe(255);
      }
    }

    // Center row of top-left finder pattern: module y = border + 3
    const finderY = (border + 3) * k + Math.floor(k / 2);
    const runs: { val: number; len: number }[] = [];
    for (let x = 0; x < (border + 8) * k; x++) {
      const v = pixels[finderY * side + x]!;
      const last = runs[runs.length - 1];
      if (last && last.val === v) last.len++;
      else runs.push({ val: v, len: 1 });
    }
    // Expect quiet zone (4*k white), then finder 1:1:3:1:1 (k black, k white, 3k black, k white, k black), then separator (k white)
    expect(runs).toEqual([
      { val: 255, len: 4 * k },
      { val: 1, len: 1 * k },
      { val: 255, len: 1 * k },
      { val: 1, len: 3 * k },
      { val: 255, len: 1 * k },
      { val: 1, len: 1 * k },
      { val: 255, len: 1 * k },
    ]);
  });
});

describe("resolveAvailPhysWidth & buildCanvasTransform", () => {
  test("trusts devicePixelContentBoxSize when it tracks DPR and falls back when unscaled", () => {
    // Native 2x Retina: dpInlineSize matches rectW * dpr
    expect(resolveAvailPhysWidth(280, 2, 560)).toBe(560);
    // Native 1.25x zoom: dpInlineSize within 1px of rectW * dpr
    expect(resolveAvailPhysWidth(334, 1.25, 418)).toBe(418);
    // Emulated 2x where dpInlineSize mistakenly reports unscaled 1x CSS pixels (280 vs 560)
    expect(resolveAvailPhysWidth(280, 2, 280)).toBe(560);
    // Emulated 0.75x where dpInlineSize reports 280 instead of 210
    expect(resolveAvailPhysWidth(280, 0.75, 280)).toBe(210);
    // Fallback when dpInlineSize is unavailable (Safari)
    expect(resolveAvailPhysWidth(334, 1.5, undefined)).toBe(501);
  });

  test("builds exact translate + inverse-DPR scale transform", () => {
    expect(buildCanvasTransform({ shiftXCss: 0, shiftYCss: 0, dpr: 1 })).toBe("");
    expect(buildCanvasTransform({ shiftXCss: 0, shiftYCss: 0, dpr: 2 })).toBe("scale(0.5)");
    expect(buildCanvasTransform({ shiftXCss: 0.25, shiftYCss: -0.5, dpr: 1 })).toBe(
      "translate(0.25px, -0.5px)",
    );
    expect(buildCanvasTransform({ shiftXCss: 0.2, shiftYCss: 0, dpr: 1.25 })).toBe(
      "translate(0.2px, 0px) scale(0.8)",
    );
  });
});
