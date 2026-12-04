import { memo, useEffect, useRef } from "react";

interface RisingSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  life: number;
  maxLife: number;
}

interface FrostDust {
  /** Normalized 0..1 position inside the composer box */
  nx: number;
  ny: number;
  size: number;
  alpha: number;
  phase: number;
  hasFilament: boolean;
  angle: number;
  filamentLen: number;
}

/**
 * Renders an icy blue energy wave + rising particles along the top edge of the
 * composer, plus subtle frost-crystal stardust along the inner corners/sides.
 */
export const ComposerFrostEffects = memo(function ComposerFrostEffects() {
  const topCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const innerCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 60fps Canvas animation for composer frost & rising sparks
  useEffect(() => {
    const topCanvas = topCanvasRef.current;
    const innerCanvas = innerCanvasRef.current;
    if (!topCanvas || !innerCanvas) return;
    const topCtx = topCanvas.getContext("2d");
    const innerCtx = innerCanvas.getContext("2d");
    if (!topCtx || !innerCtx) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let animId = 0;
    let tick = 0;

    const TOP_CANVAS_H = 26;

    // Pre-generate frost stardust concentrated around the right edge & bottom-left corner
    const dusts: FrostDust[] = [];
    for (let i = 0; i < 240; i += 1) {
      const cluster = i % 3;
      let nx: number;
      let ny: number;
      if (cluster === 0) {
        // Right side frost cloud (x: 0.72..1.0, y: 0..1.0)
        const t = Math.pow(Math.random(), 0.55);
        nx = 0.7 + t * 0.3;
        ny = Math.random();
      } else if (cluster === 1) {
        // Bottom-left corner frost (x: 0..0.24, y: 0.48..1.0)
        const t = Math.pow(Math.random(), 0.6);
        nx = (1 - t) * 0.24;
        ny = 0.45 + Math.random() * 0.55;
      } else {
        // Top-right & subtle edge scatter
        nx = Math.random() < 0.7 ? 0.8 + Math.random() * 0.2 : Math.random() * 0.14;
        ny = Math.random();
      }
      dusts.push({
        nx,
        ny,
        size: 0.65 + Math.random() * 1.45,
        alpha: 0.14 + Math.random() * 0.42,
        phase: Math.random() * Math.PI * 2,
        hasFilament: Math.random() < 0.26,
        angle: Math.random() * Math.PI * 2,
        filamentLen: 6 + Math.random() * 16,
      });
    }

    const sparks: RisingSpark[] = Array.from({ length: 28 }, () => ({
      x: Math.random() * 800,
      y: TOP_CANVAS_H - 2 - Math.random() * 14,
      vx: (Math.random() - 0.5) * 0.22,
      vy: -(0.18 + Math.random() * 0.32),
      size: 0.9 + Math.random() * 1.5,
      alpha: 0.25 + Math.random() * 0.55,
      life: Math.random() * 90,
      maxLife: 70 + Math.random() * 70,
    }));

    const resize = () => {
      const parent = innerCanvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      topCanvas.width = Math.floor(width * dpr);
      topCanvas.height = Math.floor(TOP_CANVAS_H * dpr);
      topCanvas.style.width = `${width}px`;
      topCanvas.style.height = `${TOP_CANVAS_H}px`;
      topCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      innerCanvas.width = Math.floor(width * dpr);
      innerCanvas.height = Math.floor(height * dpr);
      innerCanvas.style.width = `${width}px`;
      innerCanvas.style.height = `${height}px`;
      innerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      for (const s of sparks) {
        if (s.x > width) s.x = 24 + Math.random() * Math.max(10, width - 48);
      }
    };

    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (ro && innerCanvas.parentElement) {
      ro.observe(innerCanvas.parentElement);
    }

    const draw = () => {
      tick += 0.032;
      const isDark = document.documentElement.classList.contains("dark");

      // 1. Top energy wave + rising blue sparks
      topCtx.clearRect(0, 0, width, TOP_CANVAS_H);
      const pad = 22;
      const span = Math.max(20, width - pad * 2);
      const baseY = TOP_CANVAS_H - 1.5;

      topCtx.beginPath();
      topCtx.moveTo(pad, baseY);
      const step = 4;
      for (let x = pad; x <= width - pad; x += step) {
        const u = (x - pad) / span;
        const edgeFade = Math.sin(u * Math.PI);
        const wave =
          (Math.sin(x * 0.038 + tick * 1.4) * 1.6 +
            Math.sin(x * 0.095 - tick * 2.1) * 1.05 +
            Math.sin(x * 0.21 + tick * 3.0) * 0.55 +
            2.2) *
          edgeFade;
        topCtx.lineTo(x, baseY - Math.max(0.4, wave));
      }
      topCtx.lineTo(width - pad, baseY);
      topCtx.closePath();

      const waveGrad = topCtx.createLinearGradient(pad, 0, width - pad, 0);
      if (isDark) {
        waveGrad.addColorStop(0, "rgba(96, 165, 250, 0.08)");
        waveGrad.addColorStop(0.5, "rgba(125, 211, 252, 0.34)");
        waveGrad.addColorStop(1, "rgba(96, 165, 250, 0.08)");
      } else {
        waveGrad.addColorStop(0, "rgba(59, 130, 246, 0.08)");
        waveGrad.addColorStop(0.5, "rgba(96, 165, 250, 0.34)");
        waveGrad.addColorStop(1, "rgba(59, 130, 246, 0.08)");
      }
      topCtx.fillStyle = waveGrad;
      topCtx.fill();

      topCtx.strokeStyle = isDark ? "rgba(147, 197, 253, 0.55)" : "rgba(59, 130, 246, 0.42)";
      topCtx.lineWidth = 1.1;
      topCtx.stroke();

      // Rising blue particles above top edge
      for (const s of sparks) {
        if (!prefersReducedMotion) {
          s.x += s.vx;
          s.y += s.vy;
          s.life += 1;
          if (s.life >= s.maxLife || s.y < 1) {
            s.x = pad + Math.random() * span;
            s.y = baseY - 2;
            s.life = 0;
            s.vx = (Math.random() - 0.5) * 0.24;
            s.vy = -(0.16 + Math.random() * 0.32);
          }
        }
        const progress = s.life / s.maxLife;
        const fade = Math.sin(progress * Math.PI);
        const a = s.alpha * fade * (isDark ? 0.9 : 0.72);
        topCtx.beginPath();
        topCtx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        topCtx.fillStyle = isDark
          ? `rgba(147, 197, 253, ${a})`
          : `rgba(59, 130, 246, ${a})`;
        topCtx.fill();
      }

      // 2. Inner frost crystal stardust (edges & corners only, clear in center)
      innerCtx.clearRect(0, 0, width, height);

      // Soft icy vignette on bottom-left and right side
      const rightFrost = innerCtx.createRadialGradient(
        width * 0.96,
        height * 0.45,
        10,
        width * 0.96,
        height * 0.45,
        Math.max(120, width * 0.26),
      );
      rightFrost.addColorStop(
        0,
        isDark ? "rgba(56, 189, 248, 0.14)" : "rgba(96, 165, 250, 0.16)",
      );
      rightFrost.addColorStop(
        0.55,
        isDark ? "rgba(99, 102, 241, 0.05)" : "rgba(147, 197, 253, 0.07)",
      );
      rightFrost.addColorStop(1, "transparent");
      innerCtx.fillStyle = rightFrost;
      innerCtx.fillRect(0, 0, width, height);

      const leftFrost = innerCtx.createRadialGradient(
        width * 0.04,
        height * 0.88,
        6,
        width * 0.04,
        height * 0.88,
        Math.max(90, width * 0.2),
      );
      leftFrost.addColorStop(
        0,
        isDark ? "rgba(56, 189, 248, 0.12)" : "rgba(96, 165, 250, 0.14)",
      );
      leftFrost.addColorStop(1, "transparent");
      innerCtx.fillStyle = leftFrost;
      innerCtx.fillRect(0, 0, width, height);

      for (const d of dusts) {
        const px = d.nx * width;
        const py = d.ny * height;
        const shimmer = 0.72 + 0.28 * Math.sin(tick * 1.1 + d.phase);
        const a = d.alpha * shimmer * (isDark ? 0.85 : 0.78);

        innerCtx.beginPath();
        innerCtx.arc(px, py, d.size, 0, Math.PI * 2);
        innerCtx.fillStyle = isDark
          ? `rgba(147, 197, 253, ${a})`
          : `rgba(59, 130, 246, ${a})`;
        innerCtx.fill();

        if (d.hasFilament) {
          innerCtx.beginPath();
          innerCtx.moveTo(px, py);
          innerCtx.lineTo(
            px + Math.cos(d.angle) * d.filamentLen,
            py + Math.sin(d.angle) * d.filamentLen,
          );
          innerCtx.strokeStyle = isDark
            ? `rgba(186, 230, 253, ${a * 0.36})`
            : `rgba(96, 165, 250, ${a * 0.32})`;
          innerCtx.lineWidth = 0.65;
          innerCtx.stroke();
        }
      }

      if (!prefersReducedMotion) {
        animId = window.requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (animId) window.cancelAnimationFrame(animId);
      ro?.disconnect();
    };
  }, []);

  return (
    <>
      <canvas
        ref={topCanvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute bottom-full left-0 z-0 block w-full"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[26px]"
      >
        <canvas ref={innerCanvasRef} className="block size-full" />
      </div>
    </>
  );
});
