import manifest from "../../public/brand/colmeia/catalogo.json";
import { isPixelPortraitKey, mediaUrl } from "./media";
import { CUSTOM_PREFIX, customAvatarUrl, isCustomAvatarId } from "./avatar/code";
import { at } from "@/lib/invariant";

/**
 * Colmeia illustration catalog: the cover and avatar artworks a member can pick for their
 * profile. The manifest in public/brand/colmeia is the single source of truth; profiles store
 * only the stable `id`, and URLs are resolved here, never taken from user input.
 *
 * Catalog art is deliberately separate from uploaded media (src/lib/media.ts): uploads are
 * private keys served through /api/media with ownership and visibility checks, while catalog
 * art is static, public brand artwork.
 */

export type ArtKind = "avatar" | "cover";

export type ArtEntry = {
  id: string;
  label: string;
  src: string;
  width: number;
  height: number;
  alt: string;
  /** Normalized 0–1 coordinates of the subject; covers only. */
  focalPoint?: { x: number; y: number };
};

const PREFIX = "/brand/colmeia/";

/** Language of the manifest's labels and alt texts (Portuguese), for lang attributes. */
export const ART_LANG = "pt";

function load(entries: ArtEntry[]): readonly ArtEntry[] {
  for (const e of entries) {
    // A manifest entry must point inside the brand folder; anything else is a packaging error.
    if (!e.src.startsWith(PREFIX) || e.src.includes("..")) throw new Error(`Invalid catalog path for ${e.id}`);
  }
  return Object.freeze(entries.map((e) => Object.freeze({ ...e })));
}

function pick(entries: readonly ArtEntry[], ids: readonly string[]): ArtEntry[] {
  return ids.map((id) => {
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw new Error(`Catalog entry ${id} is missing from catalogo.json`);
    return entry;
  });
}

export const COVER_ART = load(manifest.covers);
export const AVATAR_ART = load(manifest.avatars);

// Only the original painted landscapes and approved portraits are offered for new choices.
// The remaining catalog entries stay resolvable so existing profiles never lose saved art.
// Listed by id (not manifest position) so reordering catalogo.json changes nothing here.
const SELECTABLE_COVER_IDS = ["costa-ao-entardecer", "lagoa-ao-amanhecer", "estufa-de-azulejos", "olival-a-hora-azul"];
export const SELECTABLE_COVER_ART = Object.freeze(pick(COVER_ART, SELECTABLE_COVER_IDS));
export const SELECTABLE_AVATAR_ART = AVATAR_ART;

const byKind: Record<ArtKind, readonly ArtEntry[]> = { avatar: AVATAR_ART, cover: COVER_ART };

export const AVATAR_ART_IDS = AVATAR_ART.map((a) => a.id) as [string, ...string[]];
export const COVER_ART_IDS = COVER_ART.map((a) => a.id) as [string, ...string[]];

/** FNV-1a: picks a stable entry for a seed, so the same seed always gets the same art. */
function stablePick(entries: readonly ArtEntry[], seed: string, basis = 2166136261): ArtEntry {
  if (entries.length === 0) throw new Error("Colmeia catalog has no entries to fall back on");
  let hash = basis;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return at(entries, (hash >>> 0) % entries.length);
}

/**
 * Stable catalog portrait for a member who has not chosen an avatar (or whose upload fails).
 * Seed it with something permanent, such as the username, so it survives display-name changes.
 */
export function fallbackAvatar(seed: string): ArtEntry {
  return stablePick(AVATAR_ART, seed);
}

// The painted selectable covers weigh 300–450 KB; the others are ~10 KB, which suits a logo tile.
const LIGHT_COVER_ART = COVER_ART.filter((c) => !SELECTABLE_COVER_IDS.includes(c.id));

/** Lightweight pixel landscape used for projects and organizations without a logo. */
export function fallbackEntityArt(seed: string, kind: "org" | "project"): ArtEntry {
  return stablePick(LIGHT_COVER_ART.length > 0 ? LIGHT_COVER_ART : COVER_ART, seed, kind === "org" ? 2166136261 : 3339675911);
}

/**
 * The catalog entry for an id of the given kind, or null (unknown id or wrong kind). Avatars
 * made in the avatar builder use "custom:<code>" ids and are drawn by /api/avatars/<code>.
 */
export function findArt(kind: ArtKind, id: string | null | undefined): ArtEntry | null {
  if (!id) return null;
  if (kind === "avatar" && isCustomAvatarId(id)) {
    const code = id.slice(CUSTOM_PREFIX.length);
    return { id, label: "Custom avatar", src: customAvatarUrl(code), width: 320, height: 320, alt: "" };
  }
  return byKind[kind].find((a) => a.id === id) ?? null;
}

export function isCustomArt(id: string | null | undefined): boolean {
  return isCustomAvatarId(id);
}

export function isArtId(kind: ArtKind, id: string): boolean {
  return findArt(kind, id) !== null;
}

/** CSS object-position for a cover's focal point, e.g. "62% 58%". */
export function focalPosition(art: Pick<ArtEntry, "focalPoint"> | null | undefined): string {
  const f = art?.focalPoint;
  if (!f) return "50% 50%";
  const pct = (n: number) => `${Math.round(Math.min(1, Math.max(0, n)) * 1000) / 10}%`;
  return `${pct(f.x)} ${pct(f.y)}`;
}

/** What to show for a profile image: an uploaded key or a catalog illustration (never both). */
export type ProfileImage = { src: string; alt: string; pixelated: boolean; position: string } | null;

export function resolveProfileImage(kind: ArtKind, source: { key?: string | null; art?: string | null }): ProfileImage {
  const art = findArt(kind, source.art);
  if (art) return { src: art.src, alt: art.alt, pixelated: true, position: kind === "cover" ? focalPosition(art) : "50% 47%" };
  const url = mediaUrl(source.key);
  // Avatar uploads are pixel portraits (crisp scaling); older uploads and covers are photos.
  return url ? { src: url, alt: "", pixelated: isPixelPortraitKey(source.key), position: "50% 50%" } : null;
}
