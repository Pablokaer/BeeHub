"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

type Img = { src: string; className?: string; style?: CSSProperties };

/**
 * Decorative image that swaps to a catalog fallback if it fails to load, so a broken upload
 * never leaves an empty frame. Only one image is requested at a time.
 */
export function FallbackImg({ image, fallback }: { image: Img; fallback: Img }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const ref = useRef<HTMLImageElement>(null);
  const failed = failedSrc === image.src;
  const shown = failed ? fallback : image;

  // A server-rendered image can fail before hydration attaches onError; catch that on mount.
  useEffect(() => {
    const img = ref.current;
    if (!failed && img?.complete && img.naturalWidth === 0) setFailedSrc(image.src);
  }, [failed, image.src]);

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      key={shown.src}
      src={shown.src}
      alt=""
      loading="lazy"
      decoding="async"
      className={shown.className}
      style={shown.style}
      onError={failed ? undefined : () => setFailedSrc(image.src)}
    />
  );
}
