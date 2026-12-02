// Metastable mark: a ball resting in a shallow well of an energy landscape, next to a deeper one.
// That is what a metastable state is: stable until a big enough push sends it somewhere worse.
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="Metastable logo">
      <defs>
        <linearGradient id="ms-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b5cf6" />
          <stop offset="0.55" stopColor="#3e7bfa" />
          <stop offset="1" stopColor="#06b6d4" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#ms-bg)" />
      <path
        d="M4 10.5 C7.5 10.5 8 18 11.5 18 C14.5 18 14.8 13.6 17.4 13.6 C20.5 13.6 20.8 25 24.4 25 C26.6 25 27.4 21 28 18.5"
        fill="none"
        stroke="#fff"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="11.5" cy="13.9" r="2.9" fill="#ffb547" stroke="#fff" strokeWidth="1.2" />
    </svg>
  );
}
