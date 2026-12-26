/**
 * Inline SVG cricket-ball brand mark with seam arc and live broadcast dot paired with single-line wordmark.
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
        <circle cx="13" cy="14" r="10.5" fill="var(--brand)" />
        <path
          d="M8 7.5C11.5 11.2 11.5 16.8 8 20.5"
          stroke="var(--on-brand)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          d="M18 7.5C14.5 11.2 14.5 16.8 18 20.5"
          stroke="var(--on-brand)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <circle cx="22.5" cy="6.5" r="3.5" fill="var(--live)" stroke="var(--surface)" strokeWidth="1.6" />
      </svg>
      <span className="brand-wordmark display-num">
        Krikbuzz <span className="brand-wordmark-live">Live</span>
      </span>
    </span>
  );
}
