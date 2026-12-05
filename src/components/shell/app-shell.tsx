import Link from "next/link";
import { Suspense } from "react";
import { getViewer } from "@/server/auth/viewer";
import { needsTermsAcceptance } from "@/server/auth/service";
import { unreadNotificationCount } from "@/server/notifications";
import { unreadConversationCount } from "@/server/messaging";
import { isStaff } from "@/server/auth/types";
import { env } from "@/server/env";
import { siteConfig } from "@/lib/constants";
import { fill, rich } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";
import { getI18n } from "@/server/i18n";
import { LanguageSwitcher } from "../i18n/language-switcher";
import { ButtonLink } from "../ui/button";
import { ActionButton } from "../ui/action-button";
import { PixelIcon, type PixelIconName } from "../colmeia/pixel-icon";
import { resendVerificationAction } from "@/app/actions/auth";
import { acceptTermsAction } from "@/app/actions/settings";
import { NavLink } from "./nav-link";
import { UserMenu } from "./user-menu";
import { ThemeToggle } from "./theme-toggle";
import { MeetBia } from "./meet-bia";

/** Bia with the pixel wordmark: the Colmeia header identity. `label` names the link (default: English, for the skeleton). */
export function Wordmark({ href = "/", label = `${siteConfig.name} home` }: { href?: string; label?: string }) {
  return (
    <Link href={href} className="cm-wordmark" aria-label={label}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/bia-logo-v2.png" width={42} height={42} alt="" aria-hidden="true" />
      <span aria-hidden="true">
        Bee<b>Hub</b>
      </span>
      <i className="cm-logo-cell" aria-hidden="true" />
    </Link>
  );
}

function SearchBox({ t }: { t: Messages["nav"] }) {
  return (
    <form action="/discover" role="search" className="cm-search" aria-label={fill(t.searchSite, { site: siteConfig.name })}>
      <label htmlFor="global-search" className="sr-only">
        {t.searchLabel}
      </label>
      <PixelIcon name="search" size={17} />
      <input id="global-search" name="q" type="search" placeholder={t.searchPlaceholder} autoComplete="off" />
      <button type="submit">{t.searchButton}</button>
    </form>
  );
}

function Drips() {
  return (
    <div className="cm-drips" aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
}

/** Top bar. Reads the session, so it renders inside a Suspense boundary. */
export async function TopBar() {
  const [viewer, { t }] = await Promise.all([getViewer(), getI18n()]);
  const nav = t.nav;
  const notifications = viewer ? await unreadNotificationCount(viewer.id) : 0;
  // Accounts created before the acceptance records, or after a version bump in src/lib/legal.ts.
  const termsDue = viewer ? await needsTermsAcceptance(viewer.id) : false;

  return (
    <>
      <header className="cm-header">
        <div className="cm-header-inner">
          <Wordmark href={viewer ? "/feed" : "/"} label={fill(t.common.siteHome, { site: siteConfig.name })} />
          <SearchBox t={nav} />
          <div className="cm-header-actions">
            <ThemeToggle labels={{ night: nav.night, day: nav.day, nightLabel: nav.nightLabel, dayLabel: nav.dayLabel }} />
            {viewer ? (
              <>
                <Link href="/notifications" className="cm-header-button" aria-label={notifications ? fill(nav.notificationsUnread, { count: notifications }) : nav.notifications}>
                  <PixelIcon name="bell" size={25} />
                  {notifications > 0 && (
                    <span className="cm-header-badge" aria-hidden="true">
                      {notifications > 99 ? "99+" : notifications}
                    </span>
                  )}
                </Link>
                <UserMenu
                  name={viewer.displayName}
                  username={viewer.username}
                  avatarKey={viewer.avatarKey}
                  avatarArt={viewer.avatarArt}
                  menuLabel={fill(nav.accountMenuFor, { name: viewer.displayName })}
                  signOutLabel={nav.signOut}
                  items={[
                    [
                      { href: `/u/${viewer.username}`, label: nav.viewProfile },
                      { href: "/profile/edit", label: nav.editProfile },
                    ],
                    [
                      { href: "/my-projects", label: nav.myProjects },
                      { href: "/opportunities/manage", label: nav.myOpportunities },
                      { href: "/applications", label: nav.myApplications },
                      { href: "/applications/received", label: nav.receivedApplications },
                      { href: "/saved", label: nav.savedPosts },
                    ],
                    [
                      { href: "/analytics", label: nav.analytics },
                      { href: "/settings", label: nav.settings },
                      ...(isStaff(viewer) ? [{ href: "/moderation", label: nav.moderation }, { href: "/admin/funnel", label: nav.funnel }] : []),
                    ],
                  ]}
                />
              </>
            ) : (
              <>
                <Link href="/login" className="cm-header-button">
                  {t.common.signIn}
                </Link>
                <ButtonLink href="/signup" size="sm" className="min-h-10">
                  {t.common.join}
                </ButtonLink>
              </>
            )}
          </div>
        </div>
        <Drips />
      </header>
      {viewer && isStaff(viewer) && !viewer.twoFactorEnabled && (
        <div className="cm-verify">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 pt-4 text-[13px]">
            <span>{nav.staffNeeds2fa}</span>
            <Link href="/settings/security" className="font-semibold underline underline-offset-2">
              {nav.setItUp}
            </Link>
          </div>
        </div>
      )}
      {viewer && !viewer.emailVerified && (
        <div className="cm-verify">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 pt-4 text-[13px]">
            <span>{rich(nav.confirmEmail, { email: <strong>{viewer.email}</strong> })}</span>
            <ActionButton action={resendVerificationAction} variant="ghost" size="sm" className="h-7 text-warn">
              {nav.resendLink}
            </ActionButton>
            {env().NODE_ENV !== "production" && (
              <Link href="/dev/mailbox" className="underline underline-offset-2">
                {nav.devMailbox}
              </Link>
            )}
          </div>
        </div>
      )}
      {termsDue && (
        <div className="cm-verify">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 pt-4 text-[13px]">
            <span>
              {rich(nav.termsUpdated, {
                terms: (
                  <Link href="/terms" className="underline underline-offset-2" target="_blank">
                    {t.common.terms}
                    <span className="sr-only">{t.common.opensInNewTab}</span>
                  </Link>
                ),
                privacy: (
                  <Link href="/privacy" className="underline underline-offset-2" target="_blank">
                    {t.common.privacyPolicy}
                    <span className="sr-only">{t.common.opensInNewTab}</span>
                  </Link>
                ),
                site: siteConfig.name,
              })}
            </span>
            <ActionButton action={acceptTermsAction} variant="ghost" size="sm" className="h-7 text-warn">
              {nav.acceptTerms}
            </ActionButton>
          </div>
        </div>
      )}
    </>
  );
}

type RailItem = { href: string; label: string; icon: PixelIconName; badge?: number; match?: string };

/** Navigation rail beside the content (tablet and desktop), with the apiary and Bia. */
export async function SideRail() {
  const [viewer, { t }] = await Promise.all([getViewer(), getI18n()]);
  const nav = t.nav;
  const messages = viewer ? await unreadConversationCount(viewer.id) : 0;
  const items: RailItem[] = [
    ...(viewer ? [{ href: "/feed", label: nav.feed, icon: "house" as const }] : []),
    { href: "/discover", label: t.common.discover, icon: "compass" },
    { href: "/opportunities", label: t.common.opportunities, icon: "briefcase" },
    ...(viewer
      ? [
          { href: "/network", label: nav.network, icon: "users" as const },
          { href: "/messages", label: nav.messages, icon: "envelope" as const, badge: messages },
          { href: "/saved", label: nav.saved, icon: "bookmark" as const },
        ]
      : []),
  ];
  return (
    <aside className="cm-rail" aria-label={nav.sections}>
      <div className="panel cm-rail-inner">
        <nav className="cm-nav" aria-label={nav.main}>
          {items.map((i) => (
            <NavLink key={i.href} href={i.href} variant="rail" badge={i.badge} match={i.match}>
              <PixelIcon name={i.icon} size={24} />
              <span>{i.label}</span>
            </NavLink>
          ))}
          {!viewer && (
            <p className="px-2 pt-3 text-[13px] text-muted">
              <Link href="/login" className="link font-semibold">
                {t.common.signIn}
              </Link>{" "}
              {nav.railSignInPrompt}
            </p>
          )}
        </nav>
        <MeetBia t={t.bia} closeLabel={t.common.close} />
        {/* Hive scene from the approved concept (docs/design/references/hive-rail-concept.png). */}
        <div className="cm-apiary" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/hive-rail.webp" alt="" width={272} height={581} decoding="async" />
        </div>
      </div>
    </aside>
  );
}

export function SideRailSkeleton() {
  return (
    <aside className="cm-rail" aria-hidden="true">
      <div className="panel cm-rail-inner" />
    </aside>
  );
}

export function TopBarSkeleton() {
  return (
    <header className="cm-header">
      <div className="cm-header-inner" aria-hidden="true">
        <Wordmark />
        <div className="cm-search h-[44px]" />
        <div />
      </div>
      <Drips />
    </header>
  );
}

/** Site footer, with the language switcher. Reads the request's locale, so it streams in behind its own boundary. */
export function Footer() {
  return (
    <Suspense fallback={<div className="mx-auto mt-16 h-20 w-[min(100%-24px,1480px)] border-t border-line-strong" aria-hidden="true" />}>
      <FooterContent />
    </Suspense>
  );
}

async function FooterContent() {
  const { t, locale } = await getI18n();
  return (
    <footer className="mx-auto mt-16 w-[min(100%-24px,1480px)] border-t border-line-strong px-1 py-6 text-xs text-muted">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>{siteConfig.name}</span>
        <Link href="/terms" className="hover:text-ink">
          {t.footer.terms}
        </Link>
        <Link href="/privacy" className="hover:text-ink">
          {t.footer.privacy}
        </Link>
        <Link href="/discover" className="hover:text-ink">
          {t.common.discover}
        </Link>
        <Link href="/opportunities" className="hover:text-ink">
          {t.common.opportunities}
        </Link>
        <Link href="/contact" className="hover:text-ink">
          {t.footer.contact}
        </Link>
        <LanguageSwitcher current={locale} label={t.language.label} className="sm:ml-auto" />
      </div>
    </footer>
  );
}
