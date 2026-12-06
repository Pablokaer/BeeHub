import type { Metadata } from "next";
import { Bookmark } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listSavedPosts } from "@/server/posts";
import { EmptyState, PageHeader } from "@/components/ui/misc";
import { PostList } from "@/components/post-card";
import { getI18n } from "@/server/i18n";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.feed.saved.title };
}

export default async function SavedPage() {
  const viewer = await requireViewerPage("/saved");
  const [posts, { t: messages }] = await Promise.all([listSavedPosts(viewer), getI18n()]);
  const t = messages.feed.saved;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={t.title} description={t.description} />
      {posts.length === 0 ? (
        <EmptyState icon={<Bookmark />} title={t.emptyTitle}>
          {t.emptyBody}
        </EmptyState>
      ) : <PostList posts={posts} signedIn />}
    </div>
  );
}
