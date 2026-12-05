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

// Shared by generateMetadata and the page, so the post loads once per request.
const loadPost = cache(getPost);

/** Who the post is by, as its byline shows it: the project or organization, else the person. */
function postTitle(post: NonNullable<Awaited<ReturnType<typeof getPost>>>) {
  return `Post by ${post.project?.name ?? post.organization?.name ?? post.author.profile?.displayName ?? post.author.username}`;
}

export async function generateMetadata({ params }: PageProps<"/posts/[id]">): Promise<Metadata> {
  const { id } = await params;
  const post = await loadPost(await getViewer(), id);
  return { title: post ? postTitle(post) : "Post" };
}

export default async function PostPage({ params }: PageProps<"/posts/[id]">) {
  const { id } = await params;
  const viewer = await getViewer();
  const post = await loadPost(viewer, id);
  if (!post) notFound();
  const [comments, likers] = await Promise.all([listComments(viewer, post.id), listLikers(viewer, post.id, 12)]);
  return (
    <div className="mx-auto grid max-w-5xl gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="sr-only">{postTitle(post)}</h1>
        <PostCard post={post} signedIn={!!viewer} standalone />
        <Panel>
          <SectionTitle>Comments ({post.commentCount})</SectionTitle>
          <Comments
            postId={post.id}
            viewerId={viewer?.id ?? null}
            canComment={!!viewer?.emailVerified}
            canModerate={post.canDelete}
            comments={comments.map((c) => ({ ...c, createdAt: c.createdAt.toISOString(), replies: c.replies.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) }))}
          />
          {!viewer && (
            <p className="mt-3 text-sm text-muted">
              <Link href={`/login?next=/posts/${post.id}`} className="link">
                Sign in
              </Link>{" "}
              to join the conversation.
            </p>
          )}
        </Panel>
      </div>
      {likers.length > 0 && (
        <aside aria-label="Liked by">
          <Panel>
            <SectionTitle>Liked by</SectionTitle>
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
