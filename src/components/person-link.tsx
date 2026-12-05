import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { personHref } from "@/lib/people";

type LinkProps = { children: ReactNode } & Omit<ComponentProps<typeof Link>, "href">;

/** A link when there is somewhere to go, plain text otherwise (hover and link underline styles dropped). */
export function MaybeLink({ href, children, ...rest }: LinkProps & { href: string | null }) {
  if (!href) {
    const className =
      typeof rest.className === "string" ? rest.className.replace(/\S*hover:\S+|(?<!\S)link-subtle(?!\S)/g, "").replace(/\s+/g, " ").trim() : undefined;
    return (
      <span className={className} aria-hidden={rest["aria-hidden"]}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} {...rest}>
      {children}
    </Link>
  );
}

/**
 * Link to a person's profile. The members-only placeholder shown to signed-out visitors
 * ("BeeHub member", see src/lib/people.ts) has no profile to open, so it renders as text.
 */
export function PersonLink({ person, ...rest }: LinkProps & { person: { username: string } }) {
  return <MaybeLink href={personHref(person)} {...rest} />;
}
