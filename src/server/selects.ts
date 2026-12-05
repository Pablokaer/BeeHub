import "server-only";
import type { Prisma } from "@/generated/prisma/client";

/** Shared Prisma `select` shapes for list/card views. They never include private fields. */

/**
 * Profile fields of a person shown on a card or byline. `visibility` lets `redactPeople`
 * (person-visibility.ts) hide members-only profiles from signed-out visitors, so every
 * person select must include it. Redaction fails closed: a person selected without
 * `profile.visibility` is treated as members-only and shown as a placeholder.
 */
export const personProfileSelect = { displayName: true, headline: true, avatarKey: true, avatarArt: true, visibility: true } as const;

/** A person in bylines and member lists (post authors, commenters, team members, creators). */
export const personSelect = { id: true, username: true, status: true, profile: { select: personProfileSelect } } as const;

export const userCardSelect = {
  id: true,
  username: true,
  profile: { select: { ...personProfileSelect, location: true, showLocation: true, availability: true } },
} as const;

export const projectCardSelect = {
  id: true,
  slug: true,
  name: true,
  summary: true,
  logoKey: true,
  stage: true,
  category: true,
  visibility: true,
  isOpenSource: true,
  acceptsBeginners: true,
  updatedAt: true,
  tags: { select: { kind: true, tag: { select: { slug: true, name: true } } } },
  organization: { select: { slug: true, name: true } },
  _count: { select: { members: true, opportunities: { where: { status: "OPEN" as const } } } },
} as const;

export const orgCardSelect = {
  id: true,
  slug: true,
  name: true,
  tagline: true,
  logoKey: true,
  type: true,
  industry: true,
  location: true,
  size: true,
  tags: { select: { tag: { select: { slug: true, name: true } } } },
  _count: { select: { members: true, projects: true } },
} as const;

export const opportunityCardSelect = {
  id: true,
  title: true,
  position: true,
  category: true,
  collaborationType: true,
  workMode: true,
  location: true,
  experienceLevel: true,
  isPaid: true,
  compensationType: true,
  compensation: true,
  status: true,
  publishedAt: true,
  deadline: true,
  createdAt: true,
  tags: { select: { kind: true, tag: { select: { slug: true, name: true } } } },
  project: { select: { id: true, slug: true, name: true, logoKey: true } },
  organization: { select: { id: true, slug: true, name: true, logoKey: true } },
  createdBy: { select: personSelect },
  _count: { select: { applications: true } },
} as const;

export type OpportunityCardData = Prisma.OpportunityGetPayload<{ select: typeof opportunityCardSelect }>;
export type ProjectCardData = Prisma.ProjectGetPayload<{ select: typeof projectCardSelect }>;
export type OrgCardData = Prisma.OrganizationGetPayload<{ select: typeof orgCardSelect }>;
export type UserCardData = Prisma.UserGetPayload<{ select: typeof userCardSelect }>;
