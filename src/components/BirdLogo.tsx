// Get Payment — bird logo, drawn entirely in code (inline SVG).
// No image file is needed, so the logo can never break in deployment.
//
// Design (approved direction): teal flying bird, wings spread, carrying a
// gold coin in its beak. No eyes and no facial features, per the owner's
// Islamic requirement — the bird is a pure silhouette.

export function BirdLogo({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label="Get Payment"
    >
      <defs>
        <linearGradient id="birdBg" x1="0" y1="0" x2="0.6" y2="1">
          <stop offset="0" stopColor="#14b8a6" />
          <stop offset="1" stopColor="#134e4a" />
        </linearGradient>
        <linearGradient id="birdBody" x1="0" y1="0" x2="1" y2="0.5">
          <stop offset="0" stopColor="#99f6e4" />
          <stop offset="1" stopColor="#0d9488" />
        </linearGradient>
        <radialGradient id="birdCoin" cx="0.35" cy="0.3" r="0.9">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="0.55" stopColor="#fbbf24" />
          <stop offset="1" stopColor="#d97706" />
        </radialGradient>
      </defs>
      <rect width="64" height="64" rx="12" fill="url(#birdBg)" />
      {/* Raised wing: broad blade swept back, base hidden behind the body */}
      <path d="M44 34 Q30 18 16 8 Q20 24 30 38 Z" fill="#2dd4bf" />
      {/* Body: tail left, head + pointed beak right */}
      <path
        d="M4 40 C12 32 20 29 28 28 C34 27 40 25 44 23 C47 22 50 24 51 27 L60 30 L50 34 C47 39 39 43 29 44 C19 45 8 44 4 40 Z"
        fill="url(#birdBody)"
      />
      {/* Sleek pointed tail */}
      <path d="M14 41 C8 46 3 51 0 57 C6 53 12 48 17 43 Z" fill="#0d9488" />
      {/* Gold coin held in the beak */}
      <circle
        cx="56"
        cy="34"
        r="6.5"
        fill="url(#birdCoin)"
        stroke="#b45309"
        strokeWidth="0.8"
      />
      <circle
        cx="56"
        cy="34"
        r="4"
        fill="none"
        stroke="#b45309"
        strokeWidth="0.7"
        opacity="0.55"
      />
    </svg>
  );
}
