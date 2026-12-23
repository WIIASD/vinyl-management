import { useEffect, useState } from "react";

interface CoverArtProps {
  src: string | null | undefined;
  title: string;
  className?: string;
  eager?: boolean;
}

export function CoverArt({ src, title, className = "", eager = false }: CoverArtProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-[#241f1a] to-[#15120f] ${className}`}
        aria-label={title}
      >
        <svg viewBox="0 0 120 120" className="h-3/4 w-3/4 opacity-85" aria-hidden="true">
          <circle cx="60" cy="60" r="52" fill="#171411" stroke="#3a3229" strokeWidth="1.5" />
          <circle cx="60" cy="60" r="44" fill="none" stroke="#2f2922" strokeWidth="1" />
          <circle cx="60" cy="60" r="36" fill="none" stroke="#3a3229" strokeWidth="1" />
          <circle cx="60" cy="60" r="28" fill="none" stroke="#2f2922" strokeWidth="1" />
          <circle cx="60" cy="60" r="18" fill="#d6a054" fillOpacity="0.9" />
          <circle cx="60" cy="60" r="4" fill="#15120f" />
        </svg>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={title}
      draggable={false}
      loading={eager ? "eager" : "lazy"}
      decoding={eager ? "sync" : "async"}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
    />
  );
}
