import type { Locale } from "../locales";

/**
 * Error-boundary copy, kept apart from the main catalogs so the root error boundary
 * (src/app/global-error.tsx), which renders without the layout and its provider, can bundle just this.
 */
const en = {
  title: "Something went wrong",
  body: "The page couldn't be loaded. Try again, and if it keeps happening, come back in a few minutes.",
  reference: "Reference: {digest}",
  retry: "Try again",
};

export type ErrorMessages = typeof en;

const ptBR: ErrorMessages = {
  title: "Algo deu errado",
  body: "Não foi possível carregar a página. Tente de novo e, se continuar acontecendo, volte daqui a alguns minutos.",
  reference: "Código de referência: {digest}",
  retry: "Tentar de novo",
};

export const errorMessages: Record<Locale, ErrorMessages> = { en, "pt-BR": ptBR };
