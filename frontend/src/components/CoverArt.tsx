import { type ImgHTMLAttributes, useLayoutEffect, useRef, useState } from "react";

interface CoverArtProps {
  src: string | null | undefined;
  title: string;
  className?: string;
  eager?: boolean;
  placeholderSrc?: string | null;
  fetchPriority?: "high" | "low" | "auto";
}

export function CoverArt({
  src,
  title,
  className = "",
  eager = false,
  placeholderSrc = null,
  fetchPriority,
}: CoverArtProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedPlaceholderSrc, setFailedPlaceholderSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const failed = Boolean(src && failedSrc === src);
  const fullLoaded = Boolean(src && loadedSrc === src);
  const placeholderFailed = Boolean(placeholderSrc && failedPlaceholderSrc === placeholderSrc);
  const hasDistinctPlaceholder = Boolean(
    placeholderSrc && placeholderSrc !== src && !placeholderFailed,
  );
  // React 18.3 warns on camelCase `fetchPriority` even though @types/react declares it.
  const fetchPriorityAttr = fetchPriority
    ? ({ fetchpriority: fetchPriority } as ImgHTMLAttributes<HTMLImageElement>)
    : undefined;

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (src && img && img.complete && img.naturalWidth > 0 && img.getAttribute("src") === src) {
      setLoadedSrc(src);
    }
  }, [src]);

  if (!src || failed) {
    if (hasDistinctPlaceholder && placeholderSrc) {
      return (
        <img
          src={placeholderSrc}
          alt={title}
          draggable={false}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          {...fetchPriorityAttr}
          onError={() => setFailedPlaceholderSrc(placeholderSrc)}
          className={`object-cover ${className}`}
        />
      );
    }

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

  if (hasDistinctPlaceholder && placeholderSrc && !fullLoaded) {
    return (
      <div className={`relative overflow-hidden ${className}`}>
        <img
          src={placeholderSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          loading="eager"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedPlaceholderSrc(placeholderSrc)}
          className="h-full w-full object-cover"
        />
        <img
          ref={imgRef}
          src={src}
          alt={title}
          draggable={false}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          {...fetchPriorityAttr}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
          className="absolute inset-0 h-full w-full object-cover opacity-0"
        />
      </div>
    );
  }

  return (
    <img
      ref={imgRef}
      src={src}
      alt={title}
      draggable={false}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      referrerPolicy="no-referrer"
      {...fetchPriorityAttr}
      onLoad={() => setLoadedSrc(src)}
      onError={() => setFailedSrc(src)}
      className={`object-cover ${className}`}
    />
  );
}
