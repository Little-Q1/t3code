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
  nx: number;
  ny: number;
  size: number;
  alpha: number;
  hasFilament: boolean;
  angle: number;
  filamentLen: number;
}

/**
 * Lightweight icy energy wave + rising sparks on top edge of composer,
 * with static cached frost-crystal stardust inside edges.
 */
export const ComposerFrostEffects = memo(function ComposerFrostEffects() {
  const topCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const innerCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 30fps top energy wave + static frost cache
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
    let lastDrawMs = 0;

    const TOP_CANVAS_H = 24;

    const dusts: FrostDust[] = [];
    for (let i = 0; i < 160; i += 1) {
      const cluster = i % 3;
      let nx: number;
      let ny: number;
      if (cluster === 0) {
        nx = 0.72 + Math.pow(Math.random(), 0.55) * 0.28;
        ny = Math.random();
      } else if (cluster === 1) {
        nx = (1 - Math.pow(Math.random(), 0.6)) * 0.22;
        ny = 0.48 + Math.random() * 0.52;
      } else {
        nx = Math.random() < 0.7 ? 0.82 + Math.random() * 0.18 : Math.random() * 0.12;
        ny = Math.random();
      }
      dusts.push({
        nx,
        ny,
        size: 0.65 + Math.random() * 1.35,
        alpha: 0.14 + Math.random() * 0.38,
        hasFilament: Math.random() < 0.25,
        angle: Math.random() * Math.PI * 2,
        filamentLen: 6 + Math.random() * 14,
      });
    }

    const sparks: RisingSpark[] = Array.from({ length: 20 }, () => ({
      x: Math.random() * 800,
      y: TOP_CANVAS_H - 2 - Math.random() * 12,
      vx: (Math.random() - 0.5) * 0.24,
      vy: -(0.22 + Math.random() * 0.36),
      size: 0.9 + Math.random() * 1.4,
      alpha: 0.28 + Math.random() * 0.5,
      life: Math.random() * 80,
      maxLife: 60 + Math.random() * 60,
    }));

    const drawInnerFrostOnce = () => {
      if (width <= 0 || height <= 0) return;
      const isDark = document.documentElement.classList.contains("dark");
      innerCtx.clearRect(0, 0, width, height);

      const rightFrost = innerCtx.createRadialGradient(
        width * 0.96,
        height * 0.45,
        10,
        width * 0.96,
        height * 0.45,
        Math.max(110, width * 0.24),
      );
      rightFrost.addColorStop(0, isDark ? "rgba(56, 189, 248, 0.13)" : "rgba(96, 165, 250, 0.14)");
      rightFrost.addColorStop(1, "transparent");
      innerCtx.fillStyle = rightFrost;
      innerCtx.fillRect(0, 0, width, height);

      const leftFrost = innerCtx.createRadialGradient(
        width * 0.04,
        height * 0.88,
        6,
        width * 0.04,
        height * 0.88,
        Math.max(85, width * 0.18),
      );
      leftFrost.addColorStop(0, isDark ? "rgba(56, 189, 248, 0.11)" : "rgba(96, 165, 250, 0.12)");
      leftFrost.addColorStop(1, "transparent");
      innerCtx.fillStyle = leftFrost;
      innerCtx.fillRect(0, 0, width, height);

      for (const d of dusts) {
        const px = d.nx * width;
        const py = d.ny * height;
        const a = d.alpha * (isDark ? 0.8 : 0.72);
        innerCtx.beginPath();
        innerCtx.arc(px, py, d.size, 0, Math.PI * 2);
        innerCtx.fillStyle = isDark ? `rgba(147, 197, 253, ${a})` : `rgba(59, 130, 246, ${a})`;
        innerCtx.fill();

        if (d.hasFilament) {
          innerCtx.beginPath();
          innerCtx.moveTo(px, py);
          innerCtx.lineTo(
            px + Math.cos(d.angle) * d.filamentLen,
            py + Math.sin(d.angle) * d.filamentLen,
          );
          innerCtx.strokeStyle = isDark
            ? `rgba(186, 230, 253, ${a * 0.34})`
            : `rgba(96, 165, 250, ${a * 0.3})`;
          innerCtx.lineWidth = 0.65;
          innerCtx.stroke();
        }
      }
    };

    const resize = () => {
      const parent = innerCanvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);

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
      drawInnerFrostOnce();
    };

    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (ro && innerCanvas.parentElement) {
      ro.observe(innerCanvas.parentElement);
    }

    const drawTopWave = (nowMs: number) => {
      if (!prefersReducedMotion) {
        animId = window.requestAnimationFrame(drawTopWave);
      }
      if (nowMs - lastDrawMs < 32 && lastDrawMs !== 0) {
        return;
      }
      lastDrawMs = nowMs;
      tick += 0.055;

      const isDark = document.documentElement.classList.contains("dark");
      topCtx.clearRect(0, 0, width, TOP_CANVAS_H);
      const pad = 22;
      const span = Math.max(20, width - pad * 2);
      const baseY = TOP_CANVAS_H - 1.5;

      topCtx.beginPath();
      topCtx.moveTo(pad, baseY);
      for (let x = pad; x <= width - pad; x += 6) {
        const u = (x - pad) / span;
        const edgeFade = Math.sin(u * Math.PI);
        const wave =
          (Math.sin(x * 0.038 + tick * 1.4) * 1.5 +
            Math.sin(x * 0.095 - tick * 2.1) * 1.0 +
            2.0) *
          edgeFade;
        topCtx.lineTo(x, baseY - Math.max(0.4, wave));
      }
      topCtx.lineTo(width - pad, baseY);
      topCtx.closePath();

      topCtx.fillStyle = isDark ? "rgba(96, 165, 250, 0.22)" : "rgba(59, 130, 246, 0.20)";
      topCtx.fill();
      topCtx.strokeStyle = isDark ? "rgba(147, 197, 253, 0.5)" : "rgba(59, 130, 246, 0.38)";
      topCtx.lineWidth = 1;
      topCtx.stroke();

      for (const s of sparks) {
        if (!prefersReducedMotion) {
          s.x += s.vx;
          s.y += s.vy;
          s.life += 1;
          if (s.life >= s.maxLife || s.y < 1) {
            s.x = pad + Math.random() * span;
            s.y = baseY - 2;
            s.life = 0;
          }
        }
        const fade = Math.sin((s.life / s.maxLife) * Math.PI);
        const a = s.alpha * fade * (isDark ? 0.85 : 0.7);
        topCtx.beginPath();
        topCtx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        topCtx.fillStyle = isDark ? `rgba(147, 197, 253, ${a})` : `rgba(59, 130, 246, ${a})`;
        topCtx.fill();
      }
    };

    drawTopWave(0);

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
