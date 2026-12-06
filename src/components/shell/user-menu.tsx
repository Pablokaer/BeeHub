"use client";

import Link from "next/link";
import { Avatar } from "../ui/avatar";
import { useMenu } from "../ui/menu";
import { logoutAction } from "@/app/actions/auth";

type Item = { href: string; label: string };

/** Account menu: a keyboard-operable menu button (see useMenu); choosing an item returns focus to the trigger. */
export function UserMenu({
  name,
  username,
  avatarKey,
  avatarArt,
  items,
  menuLabel,
  signOutLabel,
}: {
  name: string;
  username: string;
  avatarKey: string | null;
  avatarArt: string | null;
  items: Item[][];
  /** Accessible name of the trigger ("Account menu for Ana"), translated by the caller. */
  menuLabel: string;
  signOutLabel: string;
}) {
  const { open, close, triggerProps, menuProps } = useMenu();

  return (
    <div className="relative">
      <button {...triggerProps} type="button" className="cm-header-button px-1">
        <Avatar seed={username} imageKey={avatarKey} art={avatarArt} size="sm" />
        <span className="sr-only">{menuLabel}</span>
      </button>
      {open && (
        <div {...menuProps} className="absolute right-0 top-full z-40 mt-1.5 w-60 border-2 border-line-strong bg-surface py-1.5 text-ink shadow-[4px_4px_0_var(--c-header)]">
          <div role="none" className="border-b border-line px-3 pb-2 pt-1">
            <p className="truncate text-sm font-medium">{name}</p>
            <p className="truncate font-mono text-xs text-muted">@{username}</p>
          </div>
          {items.map((group, gi) => (
            <div key={gi} role="group" className="border-b border-line py-1 last:border-0">
              {group.map((i) => (
                <Link key={i.href} role="menuitem" tabIndex={-1} href={i.href} onClick={() => close({ focusTrigger: true })} className="block px-3 py-1.5 text-sm text-ink-2 hover:bg-sunken hover:text-ink">
                  {i.label}
                </Link>
              ))}
            </div>
          ))}
          <form role="none" action={logoutAction} className="pt-1">
            <button role="menuitem" tabIndex={-1} type="submit" className="block w-full px-3 py-1.5 text-left text-sm text-ink-2 hover:bg-sunken hover:text-ink">
              {signOutLabel}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
