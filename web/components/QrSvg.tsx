import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { QrCode } from "../../src/qr.ts";
import {
  buildCanvasTransform,
  computeQrPhysicalLayout,
  computeSubpixelShift,
  drawQrToCanvas,
  resolveAvailPhysWidth,
  type QrPhysicalLayout,
} from "../core/qr-layout.ts";

export interface QrSvgProps {
  qr: QrCode;
  border?: number;
  className?: string;
  ariaHidden?: boolean;
  /** Optional upper bound on rendered width in CSS pixels. */
  maxCssPx?: number;
  /** When true (e.g. inside QrDialog), also constrain height to fit inside the viewport. */
  fitViewportHeight?: boolean;
  /** Vertical chrome/margin budget in CSS pixels reserved when `fitViewportHeight` is set. */
  chromeHeightCss?: number;
  /** Optional callback notified whenever the computed physical QR layout changes. */
  onLayout?: (layout: QrPhysicalLayout) => void;
}

function buildQrSvgPath(qr: QrCode, border: number): string {
  const n = qr.size;
  const parts: string[] = [];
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
      parts.push(`M${x0 + border},${y + border}h${x - x0}v1h${x0 - x}z`);
    }
  }
  return parts.join("");
}

function layoutsEqual(a: QrPhysicalLayout | null, b: QrPhysicalLayout): boolean {
  return (
    a !== null &&
    a.gridModules === b.gridModules &&
    a.pxPerModule === b.pxPerModule &&
    a.physicalPx === b.physicalPx &&
    Math.abs(a.cssPx - b.cssPx) < 1e-6 &&
    a.isIntegerSnapped === b.isIntegerSnapped &&
    a.isSubPixelFallback === b.isSubPixelFallback
  );
}

/**
 * Unified QR code renderer.
 * - SSR (`typeof window === "undefined"`): emits clean declarative vector `<svg>` with `data-qr-grid`.
 * - Browser: measures available physical device pixels via `ResizeObserver` (`devicePixelContentBoxSize`)
 *   and `matchMedia(resolution)` DPR tracking, rendering an exact integer physical-pixel `<canvas>`
 *   laid out at integer `physicalPx` with `scale(1 / dpr)` and subpixel origin snapping whenever
 *   `availPhys >= gridModules`, and falling back cleanly to smooth vector `<svg shapeRendering="auto">`
 *   when zoomed below 1 physical pixel per module.
 */
export function QrSvg({
  qr,
  border = 4,
  className,
  ariaHidden = true,
  maxCssPx,
  fitViewportHeight = false,
  chromeHeightCss = 148,
  onLayout,
}: QrSvgProps) {
  const n = qr.size;
  const s = n + 2 * border;

  // SSR path: preserve exact declarative SVG markup for static pages and SSR tests.
  if (typeof window === "undefined") {
    const pathD = buildQrSvgPath(qr, border);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${s} ${s}`}
        shapeRendering="crispEdges"
        className={className}
        aria-hidden={ariaHidden || undefined}
        data-qr-grid={s}
      >
        <rect width="100%" height="100%" fill="#fff" />
        <path d={pathD} fill="#000" />
      </svg>
    );
  }

  return (
    <QrClientRenderer
      qr={qr}
      border={border}
      className={className}
      ariaHidden={ariaHidden}
      maxCssPx={maxCssPx}
      fitViewportHeight={fitViewportHeight}
      chromeHeightCss={chromeHeightCss}
      onLayout={onLayout}
    />
  );
}

function QrClientRenderer({
  qr,
  border = 4,
  className,
  ariaHidden = true,
  maxCssPx,
  fitViewportHeight = false,
  chromeHeightCss = 148,
  onLayout,
}: QrSvgProps) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const boxRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;

  const [layout, setLayout] = useState<QrPhysicalLayout | null>(null);
  const s = qr.size + 2 * border;

  // Notify the parent after React commits the measurement. State updaters can run during render.
  useLayoutEffect(() => {
    if (layout) onLayoutRef.current?.(layout);
  }, [layout]);

  // Only build SVG path string when we actually need the SVG fallback.
  const needsSvgPath = !layout || layout.isSubPixelFallback;
  const svgPath = useMemo(
    () => (needsSvgPath ? buildQrSvgPath(qr, border) : ""),
    [needsSvgPath, qr, border],
  );

  // Measure available physical pixels & track container resize / browser zoom / DPR changes.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const measure = (entry?: ResizeObserverEntry) => {
      const dpr = window.devicePixelRatio || 1;
      const rectW =
        entry?.contentRect && entry.contentRect.width > 0
          ? entry.contentRect.width
          : host.getBoundingClientRect().width;
      const dpInline = entry?.devicePixelContentBoxSize?.[0]?.inlineSize;
      let availPhysW = resolveAvailPhysWidth(rectW, dpr, dpInline);

      if (maxCssPx !== undefined && maxCssPx > 0) {
        availPhysW = Math.min(availPhysW, Math.floor(maxCssPx * dpr + 1e-6));
      }

      if (availPhysW <= 0) return;

      let availPhysH: number | undefined;
      if (fitViewportHeight) {
        const vvH = window.visualViewport?.height;
        const vh = vvH && vvH > 0 ? Math.min(window.innerHeight, vvH) : window.innerHeight;
        availPhysH = Math.floor(Math.max(120, vh - chromeHeightCss) * dpr + 1e-6);
      }

      const next = computeQrPhysicalLayout({
        modules: qr.size,
        border,
        availPhysW,
        availPhysH,
        dpr,
      });

      setLayout((prev) => (layoutsEqual(prev, next) ? prev : next));
    };

    measure();

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry);
    });
    try {
      ro.observe(host, { box: "device-pixel-content-box" });
    } catch {
      ro.observe(host);
    }

    let mql: MediaQueryList | null = null;
    const onDprChange = () => {
      measure();
      watchDpr();
    };
    const watchDpr = () => {
      if (mql) mql.removeEventListener("change", onDprChange);
      const curDpr = window.devicePixelRatio || 1;
      mql = window.matchMedia(`(resolution: ${curDpr}dppx)`);
      mql.addEventListener("change", onDprChange, { once: true });
    };
    watchDpr();

    const onResize = () => measure();
    window.addEventListener("resize", onResize, { passive: true });
    window.visualViewport?.addEventListener("resize", onResize, { passive: true });

    return () => {
      ro.disconnect();
      if (mql) mql.removeEventListener("change", onDprChange);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [qr.size, border, maxCssPx, fitViewportHeight, chromeHeightCss]);

  // Paint crisp integer-module canvas and snap its origin to exact integer device pixels.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    if (!layout?.isIntegerSnapped || !canvas || !box) return;

    drawQrToCanvas(canvas, qr, border, layout.pxPerModule);

    const snapOrigin = () => {
      const el = canvasRef.current;
      const b = boxRef.current;
      if (!el || !b) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = b.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const { shiftXCss, shiftYCss } = computeSubpixelShift({
        leftCss: rect.left,
        topCss: rect.top,
        dpr,
      });
      const nextTransform = buildCanvasTransform({ shiftXCss, shiftYCss, dpr });
      if (el.style.transform !== nextTransform) {
        el.style.transform = nextTransform;
      }
    };

    snapOrigin();

    // Re-snap after any scroll, resize, or late layout/font shift (throttled to rAF).
    let rafId = 0;
    const scheduleSnap = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        snapOrigin();
      });
    };

    window.addEventListener("scroll", scheduleSnap, { passive: true });
    window.addEventListener("resize", scheduleSnap, { passive: true });
    const fontsReady = document.fonts?.ready;
    let cancelled = false;
    fontsReady?.then(() => {
      if (!cancelled) snapOrigin();
    });

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleSnap);
      window.removeEventListener("resize", scheduleSnap);
    };
  }, [qr, border, layout]);

  const initialTransform =
    layout?.isIntegerSnapped
      ? buildCanvasTransform({ shiftXCss: 0, shiftYCss: 0, dpr: window.devicePixelRatio || 1 })
      : "";

  return (
    <span
      ref={hostRef}
      className={className ? `qr-fit-host ${className}` : "qr-fit-host"}
      style={{
        width: "100%",
        maxWidth: maxCssPx !== undefined ? `${maxCssPx}px` : undefined,
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
      }}
      aria-hidden={ariaHidden || undefined}
    >
      {layout?.isIntegerSnapped ? (
        <span
          ref={boxRef}
          className="qr-box"
          style={{
            position: "relative",
            display: "block",
            flex: "none",
            width: `${layout.cssPx}px`,
            height: `${layout.cssPx}px`,
            overflow: "hidden",
            contain: "layout",
            background: "#fff",
          }}
        >
          <canvas
            ref={canvasRef}
            width={layout.physicalPx}
            height={layout.physicalPx}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: `${layout.physicalPx}px`,
              height: `${layout.physicalPx}px`,
              boxSizing: "content-box",
              transformOrigin: "0 0",
              transform: initialTransform || undefined,
              imageRendering: "pixelated",
              display: "block",
              background: "#fff",
            }}
            data-qr-grid={layout.gridModules}
            data-qr-px-per-module={layout.pxPerModule}
            data-qr-physical-px={layout.physicalPx}
            data-qr-snapped="true"
          />
        </span>
      ) : (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${s} ${s}`}
          shapeRendering="auto"
          style={{ width: "100%", height: "auto", display: "block", background: "#fff" }}
          data-qr-grid={s}
          data-qr-snapped="false"
        >
          <rect width="100%" height="100%" fill="#fff" />
          <path d={svgPath} fill="#000" />
        </svg>
      )}
    </span>
  );
}
