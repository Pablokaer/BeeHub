import { cn } from "./ui/cn";

/** Bia welcomes members; decorative instances stay silent to assistive technology. `alt` is the translated description when not decorative. */
export function BeeMascot({ className, decorative = true, alt = "Bia, the BeeHub community bee" }: { className?: string; decorative?: boolean; alt?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/brand/bia-bee-v2.png" width={1536} height={1024} alt={decorative ? "" : alt} aria-hidden={decorative || undefined} className={cn("pixel-image", className)} />
  );
}
