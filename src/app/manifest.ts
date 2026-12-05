import type { MetadataRoute } from "next";
import { siteConfig } from "@/lib/constants";

/** /manifest.webmanifest: install metadata, using the icons in src/app (icon.png, apple-icon.png). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: siteConfig.name,
    short_name: siteConfig.name,
    description: siteConfig.description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f8dfa0",
    theme_color: "#352217",
    icons: [
      { src: "/icon.png", sizes: "192x192", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
