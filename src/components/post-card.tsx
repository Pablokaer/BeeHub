import Link from "next/link";
import { Briefcase } from "lucide-react";
import { PixelIcon } from "./colmeia/pixel-icon";
import type { HydratedPost, PostCore } from "@/server/posts";
import type { Formatter } from "@/lib/format";
import type { Messages } from "@/lib/i18n/messages/en";
import { fill, rich } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";
import { mediaUrl } from "@/lib/media";
import { safeUrl } from "@/lib/text";
import { Avatar, EntityLogo } from "./ui/avatar";
import { Badge } from "./ui/misc";
import { RichText } from "./rich-text";
import { PostActions, PostMenu } from "./post-actions";
import { cn } from "./ui/cn";
import { MaybeLink, PersonLink } from "./person-link";
import { personHref, personName } from "@/lib/people";

const typeTone = (t: PostCore["type"]) => (t === "HELP_REQUEST" ? "warn" : t === "LAUNCH" || t === "ACHIEVEMENT" ? "success" : "accent");

type Text = Messages["feed"];

/** Author hierarchy: who, then (compact) what kind of post, when, and why it is in your feed. */
function Byline({ post, t, fmt, size = "md", context }: { post: PostCore; t: Text; fmt: Formatter; size?: "sm" | "md"; context?: string | null | undefined }) {
  const authorName = personName(post.author);
  // An org or project post whose author deleted their account is shown as the entity's alone.
  const anonymous = post.author.status === "DELETED";
  const entity = post.project
    ? { name: post.project.name, href: `/p/${post.project.slug}`, logo: <EntityLogo name={post.project.name} imageKey={post.project.logoKey} kind="project" size={size} /> }
    : post.organization
      ? { name: post.organization.name, href: `/o/${post.organization.slug}`, logo: <EntityLogo name={post.organization.name} imageKey={post.organization.logoKey} kind="org" size={size} /> }
      : null;
  const href = entity?.href ?? personHref(post.author);
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <MaybeLink href={href} tabIndex={-1} aria-hidden>
        {entity?.logo ?? <Avatar seed={post.author.username} imageKey={post.author.profile?.avatarKey} art={post.author.profile?.avatarArt} size={size} />}
      </MaybeLink>
      <div className="min-w-0 leading-tight">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          {/* leading-6 keeps the name a 24 px target (WCAG 2.5.8) above the small meta links. */}
          <MaybeLink href={href} className="truncate text-[15px] leading-6 font-bold hover:underline">
            {entity?.name ?? authorName}
          </MaybeLink>
          {post.type !== "TEXT" && post.type !== "OPPORTUNITY" && <Badge tone={typeTone(post.type)}>{t.postTypes[post.type]}</Badge>}
        </span>
        <p className="text-xs text-muted [overflow-wrap:break-word]">
          {entity ? (
            !anonymous && (
              <>
                {rich(t.post.by, {
                  name: (
                    <PersonLink person={post.author} className="link-subtle">
                      {authorName}
                    </PersonLink>
                  ),
                })}
              </>
            )
          ) : (
            post.author.profile?.headline
          )}
          {!(entity && anonymous) && " · "}
          <Link href={`/posts/${post.id}`} className="link-subtle">
            <time dateTime={post.createdAt.toISOString()}>{fmt.timeAgo(post.createdAt)}</time>
          </Link>
          {context && <> · {context}</>}
        </p>
      </div>
    </div>
  );
}

function Images({ images }: { images: { key: string; alt: string | null }[] }) {
  if (images.length === 0) return null;
  return (
    // Single images keep their own proportions (panoramas use the full width, uncropped);
    // galleries use square cells.
    <div className={cn("cm-media mt-3 grid gap-[3px]", images.length > 1 && "grid-cols-2")}>
      {images.map((img) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={img.key} src={mediaUrl(img.key) ?? undefined} alt={img.alt ?? ""} loading="lazy" className={cn("object-cover", images.length > 1 ? "aspect-square" : "h-auto max-h-[520px]")} />
      ))}
    </div>
  );
}

function Content({ post, t, labels }: { post: PostCore; t: Text; labels: Messages["projects"]["labels"] }) {
  const link = safeUrl(post.linkUrl);
  return (
    <>
      {post.body && <RichText text={post.body} mentions={post.mentions} className="mt-2 text-[14.5px] leading-relaxed text-ink" />}
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer nofollow ugc" className="mt-2.5 flex min-h-11 items-center gap-2 border border-line-strong bg-sunken px-3 py-2 text-sm hover:bg-accent-soft">
          <PixelIcon name="link" size={18} />
          <span className="truncate">{new URL(link).hostname}</span>
        </a>
      )}
      <Images images={post.images} />
      {post.opportunity && (
        <Link href={`/opportunities/${post.opportunity.id}`} className="cm-frame mt-3 block p-3 [--cm-panel-bg:var(--c-sunken)] hover:[--cm-panel-bg:var(--c-accent-soft)]">
          <p className="flex items-center gap-1.5 text-xs font-bold text-accent">
            <Briefcase className="size-3.5" aria-hidden /> {t.post.lookingFor}
          </p>
          <p className="mt-0.5 font-semibold text-ink">{post.opportunity.title}</p>
          <p className="text-xs text-muted">
            {labels.collaboration[post.opportunity.collaborationType]} · {labels.workMode[post.opportunity.workMode]}
            {post.opportunity.isPaid ? ` · ${t.post.paid}` : ""}
            {post.opportunity.status !== "OPEN" ? ` · ${t.post.notOpen}` : ""}
          </p>
          {post.opportunity.tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {post.opportunity.tags.map((t) => (
                <span key={t.tag.slug} className="border border-line-strong bg-surface px-2 py-0.5 text-[11.5px] font-semibold text-ink-2">
                  {t.tag.name}
                </span>
              ))}
            </div>
          )}
        </Link>
      )}
    </>
  );
}

/** "Post by <author>", or by the organization or project alone when its author deleted their account. */
function postLabel(post: PostCore, t: Text) {
  if (post.author.status === "DELETED") {
    const entityName = post.project?.name ?? post.organization?.name;
    if (entityName) return fill(t.post.label, { name: entityName });
  }
  return fill(t.post.label, { name: personName(post.author) });
}

/** Reads the request's locale, so it renders inside the page's Suspense boundary (every page using it has one). */
export async function PostCard({ post, signedIn, reason, standalone, className }: { post: HydratedPost; signedIn: boolean; reason?: string | null; standalone?: boolean; className?: string }) {
  const { t: messages, fmt, locale } = await getI18n();
  const t = messages.feed;
  const isPlainShare = !!post.repostOf && !post.body && post.images.length === 0;
  const main: PostCore = isPlainShare && post.repostOf ? post.repostOf : post;
  // A share made as an org or project whose author deleted their account is credited to the entity.
  const sharerEntity = post.author.status === "DELETED"
    ? post.project ? { name: post.project.name, href: `/p/${post.project.slug}` } : post.organization ? { name: post.organization.name, href: `/o/${post.organization.slug}` } : null
    : null;
  const sharer = sharerEntity?.name ?? personName(post.author);
  // Interactions on a plain share apply to the original post.
  const target = isPlainShare && post.repostOf ? { ...post.repostOf, liked: post.repostLiked, saved: post.repostSaved } : post;
  return (
    <article className={cn("panel cm-post", className)} aria-label={postLabel(main, t)}>
      {isPlainShare && (
        <p className="mb-1.5 flex items-center gap-1.5 text-xs text-muted">
          <PixelIcon name="share" size={14} />
          <span>
            {rich(t.post.sharedThis, {
              name: (
                <MaybeLink href={sharerEntity?.href ?? personHref(post.author)} className="link-subtle font-semibold text-ink-2">
                  {sharer}
                </MaybeLink>
              ),
            })}
          </span>
        </p>
      )}
      <div className="flex items-start justify-between gap-2">
        <Byline post={main} t={t} fmt={fmt} context={isPlainShare ? null : reason} />
        <PostMenu postId={post.id} canDelete={post.canDelete} signedIn={signedIn} redirectAfterDelete={standalone} t={t.actions} />
      </div>
      {isPlainShare && post.repostUnavailable ? (
        <p className="mt-3 border border-dashed border-line-strong p-3 text-sm text-muted">{t.post.unavailable}</p>
      ) : (
        <Content post={main} t={t} labels={messages.projects.labels} />
      )}
      {!isPlainShare && post.repostOf && (
        <div className="mt-3 border border-line-strong bg-sunken p-3">
          <Byline post={post.repostOf} t={t} fmt={fmt} size="sm" />
          <Content post={post.repostOf} t={t} labels={messages.projects.labels} />
        </div>
      )}
      {!isPlainShare && post.repostUnavailable && <p className="mt-3 border border-dashed border-line-strong p-3 text-sm text-muted">{t.post.sharedUnavailable}</p>}
      <div className="mt-2 border-t border-line pt-1">
        <PostActions
          postId={target.id}
          shareTargetId={main.id}
          liked={target.liked}
          likeCount={target.likeCount}
          commentCount={target.commentCount}
          shareCount={target.shareCount}
          saved={target.saved}
          signedIn={signedIn}
          commentsHref={`/posts/${target.id}#comments`}
          standalone={standalone}
          t={{ actions: t.actions, comments: t.comments }}
          locale={locale}
          quotePreview={
            <>
              <Byline post={main} t={t} fmt={fmt} size="sm" />
              <Content post={main} t={t} labels={messages.projects.labels} />
            </>
          }
        />
      </div>
    </article>
  );
}

/** One post per row, the same cards everywhere: feed, profiles, projects, tags and saved. */
export function PostList({ posts, signedIn }: { posts: HydratedPost[]; signedIn: boolean }) {
  return (
    <div className="flex flex-col gap-2.5">
      {posts.map((p) => (
        <PostCard key={p.id} post={p} signedIn={signedIn} />
      ))}
    </div>
  );
}
