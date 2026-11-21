export function NorthArrow({ className = "" }: { className?: string }) {
  return (
    <div
      data-map-obstacle=""
      className={`map-ui-panel glass-soft pointer-events-none flex h-12 w-12 select-none items-center justify-center rounded-full shadow-md ${className}`}
      role="img"
      aria-label="Compass rose, north is up"
    >
      <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
        <circle cx="24" cy="24" r="21" fill="var(--surface-1)" stroke="var(--border)" strokeWidth="1.5" />
        <path d="M24 5v38M5 24h38M10.6 10.6l26.8 26.8M37.4 10.6 10.6 37.4" stroke="var(--text-muted)" strokeOpacity=".38" strokeWidth="1" />
        <path d="m24 7 6.2 17L24 21l-6.2 3L24 7Z" fill="#dc3f45" stroke="#9f2028" strokeLinejoin="round" strokeWidth=".8" />
        <path d="m24 41-6.2-17L24 27l6.2-3L24 41Z" fill="#dbeafe" stroke="#475569" strokeLinejoin="round" strokeWidth=".8" />
        <circle cx="24" cy="24" r="2" fill="var(--text-primary)" />
        <text x="24" y="5.8" textAnchor="middle" dominantBaseline="ideographic" fill="var(--text-primary)" fontSize="5.5" fontWeight="700">N</text>
      </svg>
    </div>
  );
}
