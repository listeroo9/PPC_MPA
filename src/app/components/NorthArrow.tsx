export function NorthArrow({ className = "" }: { className?: string }) {
  return (
    <div
      className={`map-ui-panel pointer-events-none select-none rounded-md px-2 py-1.5 text-center shadow-md backdrop-blur-sm ${className}`}
      role="img"
      aria-label="North direction indicator"
    >
      <span className="block text-[11px] font-bold leading-none text-[var(--text-primary)]">N</span>
      <span className="block text-lg font-bold leading-4 text-blue-700" aria-hidden="true">▲</span>
    </div>
  );
}
