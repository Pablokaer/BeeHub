import type { ComponentProps } from "react";
import { getI18n } from "@/server/i18n";
import { ComposerForm } from "./composer-form";

type ComposerProps = Omit<ComponentProps<typeof ComposerForm>, "t" | "locale">;

/**
 * The post composer (./composer-form.tsx) with the strings of the request's language. A Server
 * Component, so every page that publishes (the feed, project and organization pages) keeps passing the
 * same props; it reads the locale, so it renders inside the page's Suspense boundary.
 */
export async function Composer(props: ComposerProps) {
  const { t, locale } = await getI18n();
  return <ComposerForm {...props} t={{ composer: t.feed.composer, postTypes: t.feed.postTypes }} locale={locale} />;
}
