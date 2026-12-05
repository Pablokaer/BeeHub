-- PERF-03: "For you" loads the posts of the newest opportunities matching the viewer's profile tags.

-- CreateIndex
CREATE INDEX "Post_opportunityId_idx" ON "Post"("opportunityId");
