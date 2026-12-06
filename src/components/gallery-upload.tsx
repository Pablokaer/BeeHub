"use client";

import { useState } from "react";
import type { ActionState } from "@/lib/action-state";
import { ActionForm, Field, Input, SubmitButton } from "./ui/form";
import { ImageUpload } from "./ui/image-upload";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";

export function GalleryUploadForm({ action, projectId, t }: { action: (p: ActionState, f: FormData) => Promise<ActionState>; projectId: string; t: ProjectsMessages["gallery"] }) {
  const [key, setKey] = useState(0);
  return (
    <ActionForm key={key} action={action} onSuccess={() => setKey((k) => k + 1)} className="grid gap-3 sm:grid-cols-[auto_1fr_auto] sm:items-end">
      <input type="hidden" name="projectId" value={projectId} />
      <ImageUpload name="key" label={t.image} purpose="gallery" shape="wide" />
      <Field label={t.caption} name="caption" optional>
        <Input name="caption" maxLength={200} />
      </Field>
      <SubmitButton>{t.submit}</SubmitButton>
    </ActionForm>
  );
}
