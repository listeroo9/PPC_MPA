import { useEffect, useRef, useState } from "react";

import poster from "../../../assets/hero/whale-poster.jpg";
import heroVideo from "../../../assets/hero/whale-hero.mp4";

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/** Motion is only worth its bytes on a capable, unmetered, motion-tolerant visitor. Everyone else keeps the poster. */
function shouldPlayVideo(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (window.matchMedia("(prefers-reduced-data: reduce)").matches) return false;
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? "")) return false;
  return true;
}

/**
 * Poster-first hero background. The poster is always painted (it is the stable background); the 3 MB video is only attached
 * after the page has loaded and gone idle, never when reduced motion or data saving is requested, and it fades in over the
 * poster once it is really playing. A single flat scrim keeps the overlaid text readable.
 */
export function HeroMedia() {
  const [attach, setAttach] = useState(false);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!shouldPlayVideo()) return;
    const idle = (window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
    let cancelled = false;
    const start = () => { if (!cancelled) setAttach(true); };
    const schedule = () => { if (idle) idle(start, { timeout: 2500 }); else window.setTimeout(start, 1500); };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
    return () => { cancelled = true; window.removeEventListener("load", schedule); };
  }, []);

  // If reduced motion is switched on while the page is open, stop and fall back to the poster.
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => {
      if (query.matches) { videoRef.current?.pause(); setPlaying(false); setAttach(false); }
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return (
    <div className="absolute inset-0 overflow-hidden bg-canvas" aria-hidden="true" data-hero-media={attach ? (playing ? "video" : "loading") : "poster"}>
      <img src={poster} alt="" width={1920} height={1012} {...{ fetchpriority: "high" }} decoding="async" className="absolute inset-0 size-full object-cover" />
      {attach && (
        <video
          ref={videoRef}
          className={`absolute inset-0 size-full object-cover transition-opacity duration-700 ${playing ? "opacity-100" : "opacity-0"}`}
          autoPlay
          muted
          loop
          playsInline
          preload="none"
          onPlaying={() => setPlaying(true)}
        >
          <source src={heroVideo} type="video/mp4" />
        </video>
      )}
      <div className="absolute inset-0 bg-canvas/70" />
    </div>
  );
}
