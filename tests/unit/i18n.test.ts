import { describe, expect, it } from "vitest";
import { isValidElement } from "react";
import { compactNumber, formatDate, formatMonth, formatNumber, formatterFor, plural, pluralForm, timeAgo } from "@/lib/format";
import { DEFAULT_LOCALE, isLocale, LANG_SCRIPT, localeForTag, matchAcceptLanguage, resolveLocale } from "@/lib/i18n/locales";
import { en } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { errorMessages } from "@/lib/i18n/messages/errors";
import { fill, rich } from "@/lib/i18n/text";
import { THEME_SCRIPT } from "@/components/shell/theme";

describe("locale resolution", () => {
  it("recognizes the supported locales only", () => {
    expect(isLocale("en")).toBe(true);
    expect(isLocale("pt-BR")).toBe(true);
    for (const value of ["pt", "pt-br", "EN", "fr", "", null, undefined, 1]) expect(isLocale(value)).toBe(false);
  });

  it("maps language tags to a supported locale", () => {
    expect(localeForTag("pt")).toBe("pt-BR");
    expect(localeForTag("pt-PT")).toBe("pt-BR");
    expect(localeForTag("PT_br")).toBe("pt-BR");
    expect(localeForTag("en-GB")).toBe("en");
    expect(localeForTag("es")).toBeNull();
  });

  it("matches Accept-Language by quality, then by order", () => {
    expect(matchAcceptLanguage("pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7")).toBe("pt-BR");
    expect(matchAcceptLanguage("en-US,en;q=0.9,pt-BR;q=0.8")).toBe("en");
    expect(matchAcceptLanguage("fr-FR, de;q=0.9, pt;q=0.5")).toBe("pt-BR");
    expect(matchAcceptLanguage("en;q=0.2, pt-BR;q=0.8")).toBe("pt-BR");
    expect(matchAcceptLanguage("pt;q=0, en")).toBe("en");
    expect(matchAcceptLanguage("fr, de")).toBeNull();
    expect(matchAcceptLanguage("*")).toBeNull();
    expect(matchAcceptLanguage(";;;, q=x")).toBeNull();
    expect(matchAcceptLanguage("")).toBeNull();
    expect(matchAcceptLanguage(null)).toBeNull();
  });

  it("prefers the saved preference, then the cookie, then the header, then English", () => {
    expect(resolveLocale({})).toBe(DEFAULT_LOCALE);
    expect(resolveLocale({ acceptLanguage: "pt-BR" })).toBe("pt-BR");
    expect(resolveLocale({ cookie: "en", acceptLanguage: "pt-BR" })).toBe("en");
    expect(resolveLocale({ userLocale: "pt-BR", cookie: "en", acceptLanguage: "en" })).toBe("pt-BR");
    // Invalid stored values fall through to the next source.
    expect(resolveLocale({ userLocale: "xx", cookie: "yy", acceptLanguage: "pt" })).toBe("pt-BR");
    expect(resolveLocale({ userLocale: null, cookie: undefined, acceptLanguage: "es" })).toBe("en");
  });
});

describe("pre-paint language script", () => {
  function run(cookie: string, languages: string[]) {
    const html = { lang: "en", setAttribute: () => {} };
    const document = { cookie, documentElement: html };
    const navigator = { languages, language: languages[0] };
    new Function("document", "navigator", "localStorage", THEME_SCRIPT)(document, navigator, { getItem: () => null });
    return html.lang;
  }

  it("is part of the theme script the CSP allows by hash", () => {
    expect(THEME_SCRIPT).toContain(LANG_SCRIPT);
  });

  it("sets <html lang> from the cookie, else the browser's languages, like the server", () => {
    expect(run("locale=pt-BR", ["en-US"])).toBe("pt-BR");
    expect(run("a=1; locale=en", ["pt-BR"])).toBe("en");
    expect(run("", ["fr-FR", "pt-BR"])).toBe("pt-BR");
    expect(run("", ["en-US", "pt-BR"])).toBe("en");
    expect(run("locale=klingon", ["de"])).toBe("en");
  });
});

/** Every leaf path of a catalog, with arrays by index (so lengths must match too). */
function leaves(node: unknown, path = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof node === "string") out.set(path, node);
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) for (const [p, v] of leaves(value, path ? `${path}.${key}` : key)) out.set(p, v);
  }
  return out;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}|#/g)].map((m) => m[1] ?? "#").sort();

describe("catalogs", () => {
  const english = leaves(en);
  const portuguese = leaves(ptBR);

  it("have the same keys, list lengths and placeholders in every language", () => {
    expect([...portuguese.keys()].sort()).toEqual([...english.keys()].sort());
    for (const [path, text] of english) {
      expect(placeholders(portuguese.get(path) ?? ""), path).toEqual(placeholders(text));
    }
    expect(leaves(errorMessages["pt-BR"]).size).toBe(leaves(errorMessages.en).size);
  });

  it("are actually translated", () => {
    const same = [...english].filter(([path, text]) => portuguese.get(path) === text).map(([path]) => path);
    // Proper names, the brand, and words Portuguese borrows as they are.
    expect(same.sort()).toEqual(["bia.title", "nav.feed"]);
  });
});

describe("message helpers", () => {
  it("fills placeholders and leaves unknown ones", () => {
    expect(fill("Hi {name}, {count} new", { name: "Ana", count: 3 })).toBe("Hi Ana, 3 new");
    expect(fill("{missing} stays", {})).toBe("{missing} stays");
  });

  it("puts elements where the translation places them", () => {
    const parts = rich("Aceito os {terms} e a {privacy}.", { terms: "T", privacy: "P" });
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("Aceito os ");
    expect(isValidElement(parts[1])).toBe(true);
    expect(parts[4]).toBe(".");
  });
});

describe("formatting in a locale", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

  it("formats dates and months in Brazilian Portuguese", () => {
    expect(formatDate(new Date("2026-03-09T12:00:00Z"), "pt-BR")).toBe("9 de mar. de 2026");
    expect(formatMonth("2026-03-09T12:00:00Z", "pt-BR")).toBe("mar. de 2026");
    expect(formatDate(null, "pt-BR")).toBe("");
  });

  it("describes relative times in Brazilian Portuguese", () => {
    expect(timeAgo(ago(10), now, "pt-BR")).toBe("agora mesmo");
    expect(timeAgo(ago(5 * 60), now, "pt-BR")).toBe("há 5 minutos");
    expect(timeAgo(ago(86400), now, "pt-BR")).toBe("ontem");
    expect(timeAgo(new Date("2026-05-01T12:00:00Z"), now, "pt-BR")).toBe("1 de mai. de 2026");
  });

  it("formats numbers with the locale's separators", () => {
    expect(formatNumber(1200, "pt-BR")).toBe("1.200");
    expect(formatNumber(1200)).toBe("1,200");
    expect(compactNumber(1540, "pt-BR").replace(/\s/gu, " ")).toBe("1,5 mil"); // Intl puts a no-break space before "mil"
  });

  it("picks plural forms with Intl.PluralRules", () => {
    const forms = { one: "# código", other: "# códigos" };
    expect(pluralForm(1, forms, "pt-BR")).toBe("# código");
    expect(pluralForm(2, forms, "pt-BR")).toBe("# códigos");
    expect(pluralForm(0, { one: "item", other: "items" }, "en")).toBe("items");
    expect(pluralForm(5, { other: "only" })).toBe("only");
    expect(plural(1, "member")).toBe("1 member");
    expect(plural(1200, "member")).toBe("1,200 members");
    const pt = formatterFor("pt-BR");
    expect(pt.count(1200, forms)).toBe("1.200 códigos");
    expect(pt.count(1, forms)).toBe("1 código");
    expect(pt.date("2026-03-09T12:00:00Z")).toBe("9 de mar. de 2026");
    expect(pt.timeAgo(ago(3 * 3600), now)).toBe("há 3 horas");
  });
});
