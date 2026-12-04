import { memo, useEffect, useRef } from "react";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  hue: number;
  alpha: number;
  phase: number;
  glow: boolean;
}

const PARTICLE_COUNT = 86;
const LINK_DISTANCE = 152;
const POINTER_RADIUS = 210;

export const NeuralParticleBackdrop = memo(function NeuralParticleBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages 60fps HTML5 canvas particle animation loop and resize observer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let animationFrameId = 0;
    let frameTick = 0;
    const pointer = { x: -9999, y: -9999, active: false };

    // Gemini-inspired palette: Google Blue, Indigo, Violet, Cyan, Pink-Coral
    const hues = [217, 245, 272, 194, 330];
    const particles: Particle[] = Array.from({ length: PARTICLE_COUNT }, (_, idx) => ({
      x: Math.random() * 1400,
      y: Math.random() * 900,
      vx: (Math.random() - 0.5) * 0.55,
      vy: (Math.random() - 0.5) * 0.55,
      radius: 1.4 + Math.random() * 1.9,
      hue: hues[idx % hues.length] ?? 217,
      alpha: 0.38 + Math.random() * 0.45,
      phase: Math.random() * Math.PI * 2,
      glow: idx % 2 === 0,
    }));

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      for (const p of particles) {
        if (p.x > width) p.x = Math.random() * width;
        if (p.y > height) p.y = Math.random() * height;
      }
    };

    resize();
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (resizeObserver && canvas.parentElement) {
      resizeObserver.observe(canvas.parentElement);
    }

    const onPointerMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x >= 0 && y >= 0 && x <= rect.width && y <= rect.height) {
        pointer.x = x;
        pointer.y = y;
        pointer.active = true;
      } else {
        pointer.active = false;
      }
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });

    const drawFrame = () => {
      frameTick += 0.025;
      const isDark = document.documentElement.classList.contains("dark");
      // 1. Clear frame (pointer glow ring removed per user preference)
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i]!;
        if (!prefersReducedMotion) {
          p.x += p.vx;
          p.y += p.vy;

          if (p.x < 0) {
            p.x = 0;
            p.vx = Math.abs(p.vx);
          } else if (p.x > width) {
            p.x = width;
            p.vx = -Math.abs(p.vx);
          }
          if (p.y < 0) {
            p.y = 0;
            p.vy = Math.abs(p.vy);
          } else if (p.y > height) {
            p.y = height;
            p.vy = -Math.abs(p.vy);
          }

          if (pointer.active) {
            const dx = pointer.x - p.x;
            const dy = pointer.y - p.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > 625 && distSq < POINTER_RADIUS * POINTER_RADIUS) {
              const dist = Math.sqrt(distSq);
              const pull = ((POINTER_RADIUS - dist) / POINTER_RADIUS) * 0.022;
              p.vx += (dx / dist) * pull;
              p.vy += (dy / dist) * pull;
            }
          }

          p.vx *= 0.994;
          p.vy *= 0.994;
          const speed = Math.hypot(p.vx, p.vy);
          if (speed < 0.18) {
            p.vx += (Math.random() - 0.5) * 0.05;
            p.vy += (Math.random() - 0.5) * 0.05;
          } else if (speed > 1.15) {
            p.vx = (p.vx / speed) * 1.15;
            p.vy = (p.vy / speed) * 1.15;
          }
        }

        const pulse = 0.82 + 0.26 * Math.sin(frameTick + p.phase);
        const lightness = isDark ? 70 : 54;
        const baseAlpha = Math.min(0.92, (isDark ? p.alpha * 0.88 : p.alpha * 0.74) * pulse);
        const drawRadius = p.radius * (0.92 + 0.14 * pulse);

        // Soft outer glow on accent nodes
        if (p.glow) {
          const glowRadius = drawRadius * 3.8;
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowRadius);
          grad.addColorStop(0, `hsla(${p.hue}, 86%, ${lightness}%, ${baseAlpha * 0.42})`);
          grad.addColorStop(1, "transparent");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, glowRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Core particle dot
        ctx.beginPath();
        ctx.arc(p.x, p.y, drawRadius, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${p.hue}, 84%, ${lightness}%, ${baseAlpha})`;
        ctx.fill();

        // Connect nearby particles
        for (let j = i + 1; j < particles.length; j += 1) {
          const q = particles[j]!;
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const dist = Math.hypot(dx, dy);
          if (dist < LINK_DISTANCE) {
            const lineAlpha = (1 - dist / LINK_DISTANCE) * (isDark ? 0.26 : 0.19);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.strokeStyle = `hsla(${(p.hue + q.hue) * 0.5}, 76%, ${lightness}%, ${lineAlpha})`;
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }
        }
      }

      if (!prefersReducedMotion) {
        animationFrameId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    return () => {
      if (animationFrameId) window.cancelAnimationFrame(animationFrameId);
      resizeObserver?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      data-neural-particle-backdrop="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
    >
      {/* Gemini-style flowing aurora blobs */}
      <div
        className="gemini-aurora-blob -top-32 left-1/4 size-[30rem] -translate-x-1/2 opacity-20 blur-3xl dark:opacity-16"
        style={{
          background:
            "radial-gradient(circle, rgba(66, 133, 244, 0.32) 0%, rgba(139, 92, 246, 0.12) 46%, transparent 72%)",
        }}
      />
      <div
        className="gemini-aurora-blob gemini-aurora-blob-delay right-1/6 -bottom-28 size-[28rem] opacity-18 blur-3xl dark:opacity-14"
        style={{
          background:
            "radial-gradient(circle, rgba(236, 72, 153, 0.20) 0%, rgba(56, 189, 248, 0.14) 48%, transparent 74%)",
        }}
      />
      <canvas ref={canvasRef} className="block size-full" />
    </div>
  );
});
