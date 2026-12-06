import type { Locale } from "../locales";

/**
 * Small strings of the shared UI primitives (toasts, form fields, pagination, the tag picker and the
 * image uploader), I18N-02 (#230). Those primitives are used by every area's forms, so instead of each
 * page passing strings down, the client ones read this tiny catalog with `useUiMessages()`
 * (src/components/i18n/use-ui.ts), like the error boundaries read errors.ts; server ones (Pagination)
 * pick it with the request's locale. Keep it small: it ships to the browser.
 */
export const uiEn = {
  dismiss: "Dismiss",
  optional: "(optional)",
  pagination: {
    label: "Pagination",
    first: "First page",
    previous: "Previous",
    next: "Next",
    page: "Page {page}",
  },
  tagInput: {
    placeholder: "Type and press Enter",
    limitReached: "Limit reached",
    suggestions: "Suggestions",
    remove: "Remove {tag}",
    add: "Add {tag}",
    showFewer: "Show fewer",
    showAll: "Show all ({count})",
    hideList: "Hide the full list",
    /** {label} is the field's label in lower case. */
    browseAll: "Browse all {label} ({count})",
  },
  imageUpload: {
    upload: "Upload",
    replace: "Replace",
    remove: "Remove",
    hint: "JPEG, PNG, WebP or GIF, up to 5 MB. Metadata is removed.",
    failed: "Upload failed",
    /** What /api/uploads answers (src/server/uploads.ts, src/server/http.ts), word for word, for translateText (src/lib/i18n/text.ts). */
    errors: {
      tooLarge: "Images must be smaller than {mb} MB.",
      choose: "Choose an image to upload.",
      unknownType: "Unknown upload type.",
      unsupported: "That file isn't a supported image (JPEG, PNG, WebP or GIF).",
      format: "Use a JPEG, PNG, WebP or GIF image.",
      storageQuota: "You have used your {mb} MB of image storage. Images you replaced or removed are freed within a day.",
      fileQuota: "You have reached the limit of {count} images. Images you replaced or removed are freed within a day.",
      unreadable: "The upload could not be read. Please try again.",
      unauthenticated: "You need to sign in to do that.",
      unverified: "Please verify your email address before doing that.",
      rateLimited: "Too many attempts. Please wait a moment and try again.",
      crossSite: "Cross-site request blocked.",
    },
  },
};

export type UiMessages = typeof uiEn;

export const uiPtBR: UiMessages = {
  dismiss: "Dispensar",
  optional: "(opcional)",
  pagination: {
    label: "Paginação",
    first: "Primeira página",
    previous: "Anterior",
    next: "Próxima",
    page: "Página {page}",
  },
  tagInput: {
    placeholder: "Digite e pressione Enter",
    limitReached: "Limite atingido",
    suggestions: "Sugestões",
    remove: "Remover {tag}",
    add: "Adicionar {tag}",
    showFewer: "Mostrar menos",
    showAll: "Mostrar todas ({count})",
    hideList: "Ocultar a lista completa",
    browseAll: "Ver a lista completa: {label} ({count})",
  },
  imageUpload: {
    upload: "Enviar",
    replace: "Substituir",
    remove: "Remover",
    hint: "JPEG, PNG, WebP ou GIF, até 5 MB. Os metadados são removidos.",
    failed: "Falha no envio",
    errors: {
      tooLarge: "As imagens devem ter menos de {mb} MB.",
      choose: "Escolha uma imagem para enviar.",
      unknownType: "Tipo de envio desconhecido.",
      unsupported: "Esse arquivo não é uma imagem compatível (JPEG, PNG, WebP ou GIF).",
      format: "Use uma imagem JPEG, PNG, WebP ou GIF.",
      storageQuota: "Você já usou seus {mb} MB de armazenamento de imagens. As imagens que você substituiu ou removeu são liberadas em até um dia.",
      fileQuota: "Você atingiu o limite de {count} imagens. As imagens que você substituiu ou removeu são liberadas em até um dia.",
      unreadable: "Não foi possível ler o envio. Tente de novo.",
      unauthenticated: "Você precisa entrar para fazer isso.",
      unverified: "Confirme seu endereço de e-mail antes de fazer isso.",
      rateLimited: "Muitas tentativas. Espere um pouco e tente de novo.",
      crossSite: "Pedido de outro site bloqueado.",
    },
  },
};

export const uiMessages: Record<Locale, UiMessages> = { en: uiEn, "pt-BR": uiPtBR };
