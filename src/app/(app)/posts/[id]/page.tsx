import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getViewer } from "@/server/auth/viewer";
import { getPost, listComments, listLikers } from "@/server/posts";
import { PostCard } from "@/components/post-card";
import { Panel, SectionTitle } from "@/components/ui/misc";
import { Avatar } from "@/components/ui/avatar";
import { Comments } from "./comments";
import { PersonLink } from "@/components/person-link";
import { personName } from "@/lib/people";
import { fill, rich } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";
import { getI18n } from "@/server/i18n";

// Shared by generateMetadata and the page, so the post loads once per request.
const loadPost = cache(getPost);

/** Who the post is by, as its byline shows it: the project or organization, else the person. */
function postTitle(post: NonNullable<Awaited<ReturnType<typeof getPost>>>, t: Messages) {
  return fill(t.feed.post.label, { name: post.project?.name ?? post.organization?.name ?? post.author.profile?.displayName ?? post.author.username });
}

export async function generateMetadata({ params }: PageProps<"/posts/[id]">): Promise<Metadata> {
  const { id } = await params;
  const [post, { t }] = await Promise.all([loadPost(await getViewer(), id), getI18n()]);
  return { title: post ? postTitle(post, t) : t.feed.post.fallbackTitle };
}

export default async function PostPage({ params }: PageProps<"/posts/[id]">) {
  const { id } = await params;
  const viewer = await getViewer();
  const post = await loadPost(viewer, id);
  if (!post) notFound();
  const [comments, likers, { t, locale }] = await Promise.all([listComments(viewer, post.id), listLikers(viewer, post.id, 12), getI18n()]);
  const c = t.feed.comments;
  return (
    <div className="mx-auto grid max-w-5xl gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="sr-only">{postTitle(post, t)}</h1>
        <PostCard post={post} signedIn={!!viewer} standalone />
        <Panel>
          <SectionTitle>{fill(c.heading, { count: post.commentCount })}</SectionTitle>
          <Comments
            postId={post.id}
            viewerId={viewer?.id ?? null}
            canComment={!!viewer?.emailVerified}
            canModerate={post.canDelete}
            t={c}
            locale={locale}
            comments={comments.map((c) => ({ ...c, createdAt: c.createdAt.toISOString(), replies: c.replies.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) }))}
          />
          {!viewer && (
            <p className="mt-3 text-sm text-muted">
              {rich(c.signInPrompt, {
                signIn: (
                  <Link href={`/login?next=/posts/${post.id}`} className="link">
                    {t.common.signIn}
                  </Link>
                ),
              })}
            </p>
          )}
        </Panel>
      </div>
      {likers.length > 0 && (
        <aside aria-label={c.likedBy}>
          <Panel>
            <SectionTitle>{c.likedBy}</SectionTitle>
            <ul className="flex flex-col gap-2">
              {likers.map((l) => (
                <li key={l.user.id} className="flex items-center gap-2">
                  <Avatar seed={l.user.username} imageKey={l.user.profile?.avatarKey} art={l.user.profile?.avatarArt} size="xs" />
                  <PersonLink person={l.user} className="truncate text-sm hover:underline">
                    {personName(l.user)}
                  </PersonLink>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      )}
    </div>
  );
}
