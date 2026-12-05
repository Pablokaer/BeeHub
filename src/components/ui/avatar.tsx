import { mediaUrl } from "@/lib/media";
import { ART_LANG, fallbackAvatar, fallbackEntityArt, focalPosition, resolveProfileImage } from "@/lib/art-catalog";
import { cn } from "./cn";
import { CoverWeave } from "../colmeia/cover-weave";
import { FallbackImg } from "./fallback-img";

type Size = "xs" | "sm" | "md" | "lg" | "xl";
const LOGO_SIZES: Record<Size, string> = { xs: "size-6 text-[10px]", sm: "size-8 text-xs", md: "size-10 text-sm", lg: "size-14 text-base", xl: "size-24 text-2xl" };

/**
 * Member portrait in the Colmeia honeycomb frame (honey and cocoa ring). Shows a catalog
 * illustration (pixel-sharp), an uploaded photo (normal rendering) or, when the member has
 * neither or the image fails to load, a catalog portrait picked from `seed`. Pass something
 * permanent as the seed (the username), so the portrait survives display-name changes.
 * Decorative: the surrounding link or text carries the person's name.
 */
export function Avatar({ seed, imageKey, art, size = "md", className }: { seed: string; imageKey?: string | null | undefined; art?: string | null | undefined; size?: Size; className?: string | undefined }) {
  const image = resolveProfileImage("avatar", { key: imageKey ?? null, art: art ?? null });
  const fallback = { src: fallbackAvatar(seed).src, className: "cm-avatar-fallback cm-pixel" };
  return (
    <span className={cn("cm-hex", `cm-hex-${size}`, className)} aria-hidden>
      {image ? (
        <FallbackImg image={{ src: image.src, className: cn("cm-avatar-primary", image.pixelated && "cm-pixel"), style: { objectPosition: image.position } }} fallback={fallback} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fallback.src} alt="" loading="lazy" decoding="async" className={fallback.className} />
      )}
    </span>
  );
}

/**
 * Panoramic profile cover: catalog art (focal point respected, pixel-sharp), an uploaded
 * image, or the honeycomb weave fallback when the member has not chosen one.
 */
export function ProfileCover({ imageKey, art, seed, className, alt = false }: { imageKey?: string | null | undefined; art?: string | null | undefined; seed: string; className?: string | undefined; alt?: boolean }) {
  const image = resolveProfileImage("cover", { key: imageKey ?? null, art: art ?? null });
  const tone = [...seed].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 3;
  return (
    <div className={cn("cm-cover", className)} lang={image?.pixelated && alt ? ART_LANG : undefined}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image.src} alt={alt ? image.alt : ""} decoding="async" className={cn(image.pixelated && "cm-pixel")} style={{ objectPosition: image.position }} />
      ) : (
        <CoverWeave tone={tone} />
      )}
    </div>
  );
}

/** Stepped square logo for organizations and projects; catalog art when there is no logo (or it fails). */
export function EntityLogo({ name, imageKey, kind, size = "md", className }: { name: string; imageKey?: string | null; kind: "org" | "project"; size?: Size; className?: string }) {
  const url = mediaUrl(imageKey);
  const art = fallbackEntityArt(name, kind);
  const fallback = { src: art.src, className: "cm-entity-fallback cm-pixel", style: { objectPosition: focalPosition(art) } };
  return (
    <span className={cn("cm-logo font-semibold", LOGO_SIZES[size], className)} aria-hidden>
      {url ? (
        <FallbackImg image={{ src: url, className: "cm-entity-primary" }} fallback={fallback} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fallback.src} alt="" loading="lazy" decoding="async" className={fallback.className} style={fallback.style} />
      )}
    </span>
  );
}
