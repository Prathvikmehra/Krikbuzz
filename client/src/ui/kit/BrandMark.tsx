/**
 * Inline SVG leather-red cricket ball with cream seam stitch next to the Scorebook wordmark on one line.
 */
export function BrandMark() {
  return (
    <span className="brand-lockup">
      <svg
        width="26"
        height="26"
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="brand-svg"
      >
        <circle cx="14" cy="14" r="11" fill="var(--live)" />
        <path
          d="M9.5 6.8C12.8 11 12.8 17 9.5 21.2"
          stroke="#FFF8EC"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeDasharray="2.5 2"
        />
        <path
          d="M18.5 6.8C15.2 11 15.2 17 18.5 21.2"
          stroke="#FFF8EC"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeDasharray="2.5 2"
        />
      </svg>
      <span className="brand-wordmark display-num">
        Krikbuzz <span className="brand-wordmark-live">Live</span>
      </span>
    </span>
  );
}
