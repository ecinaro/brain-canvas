import logoUrl from "../assets/logo.png";

/** Uygulama genelinde kullanılan SVG krom degradeleri. İkonlar `stroke: url(#bc-chrome-icon)` ile boyanır. */
export function ChromeDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
      <defs>
        {/* Lucide ikonları 24 birimlik kutuda çizilir; kullanıcı birimi yatay çizgilerde de çalışır. */}
        <linearGradient id="bc-chrome-icon" gradientUnits="userSpaceOnUse" x1="4" y1="2" x2="18" y2="22">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.35" stopColor="#dcdce1" />
          <stop offset="0.52" stopColor="#85858c" />
          <stop offset="0.7" stopColor="#f0f0f3" />
          <stop offset="1" stopColor="#a4a4aa" />
        </linearGradient>
        <linearGradient id="bc-chrome-icon-dark" gradientUnits="userSpaceOnUse" x1="4" y1="2" x2="18" y2="22">
          <stop offset="0" stopColor="#5a5a60" />
          <stop offset="0.4" stopColor="#141416" />
          <stop offset="0.6" stopColor="#6a6a70" />
          <stop offset="1" stopColor="#232326" />
        </linearGradient>
        <linearGradient id="bc-chrome-star" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.4" stopColor="#8f8f95" />
          <stop offset="0.58" stopColor="#f2f2f5" />
          <stop offset="1" stopColor="#4d4d53" />
        </linearGradient>

        {/* Kalem stilleri. userSpaceOnUse: yatay düz çizgide kutu yüksekliği 0 olsa da filtre çalışsın. */}
        <filter id="bc-brush-pencil" filterUnits="userSpaceOnUse" x="-4000" y="-4000" width="16000" height="16000">
          <feTurbulence type="fractalNoise" baseFrequency="1.4" numOctaves="1" seed="4" result="grain" />
          <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  2.6 0 0 0 -0.55" result="mask" />
          <feDisplacementMap in="SourceGraphic" in2="grain" scale="1.4" xChannelSelector="R" yChannelSelector="G" result="rough" />
          <feComposite in="rough" in2="mask" operator="in" />
        </filter>
        <filter id="bc-brush-chalk" filterUnits="userSpaceOnUse" x="-4000" y="-4000" width="16000" height="16000">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="2" seed="9" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="5" xChannelSelector="R" yChannelSelector="G" result="rough" />
          <feTurbulence type="fractalNoise" baseFrequency="1.8" numOctaves="1" seed="2" result="dust" />
          <feColorMatrix in="dust" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  3.2 0 0 0 -1.05" result="mask" />
          <feComposite in="rough" in2="mask" operator="in" />
        </filter>
        <filter id="bc-brush-neon" filterUnits="userSpaceOnUse" x="-4000" y="-4000" width="16000" height="16000">
          <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="near" />
          <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="far" />
          <feMerge>
            <feMergeNode in="far" />
            <feMergeNode in="near" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
    </svg>
  );
}

/** BRAIN CANVAS logo: chrome robot head with a brain. */
export function BrandLogo({ size = 36, className }: { size?: number; className?: string }) {
  return <img src={logoUrl} width={size} height={size} alt="BRAIN CANVAS" draggable={false} className={`brand-logo ${className ?? ""}`} />;
}

/** Y2K krom yıldız: kredi ve boş ekranlarda. */
export function ChromeStar({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={`no-chrome ${className ?? ""}`}>
      <path
        d="M12 0.5 C12.6 7 14 10.4 23.5 12 C14 13.6 12.6 17 12 23.5 C11.4 17 10 13.6 0.5 12 C10 10.4 11.4 7 12 0.5 Z"
        fill="url(#bc-chrome-star)"
        stroke="rgba(0,0,0,0.35)"
        strokeWidth="0.4"
      />
    </svg>
  );
}
