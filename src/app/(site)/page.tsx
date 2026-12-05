import { Fragment, Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowRight, ArrowUpRight, Building2, Check, Compass, FolderGit2, Handshake, Megaphone, MessagesSquare, Search, Sparkles, UserRound } from "lucide-react";
import { BeeMascot } from "@/components/bee-mascot";
import { OpportunityRow } from "@/components/opportunity-card";
import { ButtonLink } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { getViewer } from "@/server/auth/viewer";
import { latestOpportunities } from "@/server/opportunities";
import { getI18n } from "@/server/i18n";
import { rich } from "@/lib/i18n/text";
import "./landing.css";

// The stylesheet is global CSS scoped under the .landing root (see landing.css); these
// names mirror its class names.
const styles = {
  artHeading: "artHeading", artSection: "artSection", avatarCloud: "avatarCloud", avatarGathering: "avatarGathering",
  boardSkeleton: "boardSkeleton", boardTopline: "boardTopline", closingInner: "closingInner", closingMark: "closingMark",
  closingSection: "closingSection", coverMosaic: "coverMosaic", emptyOpportunities: "emptyOpportunities", eyebrow: "eyebrow",
  hero: "hero", heroActions: "heroActions", heroBee: "heroBee", heroCopy: "heroCopy", heroGrid: "heroGrid",
  heroLandscape: "heroLandscape", heroLead: "heroLead", heroNote: "heroNote", heroPromises: "heroPromises",
  heroTicker: "heroTicker", heroWorld: "heroWorld", journeyArt: "journeyArt", journeyContent: "journeyContent",
  journeyLead: "journeyLead", journeyList: "journeyList", journeySection: "journeySection", liveIntro: "liveIntro",
  livePulse: "livePulse", liveSection: "liveSection", opportunityBoard: "opportunityBoard", opportunityList: "opportunityList",
  pathway: "pathway", pathwayList: "pathwayList", pathwayNumber: "pathwayNumber", pathwaysSection: "pathwaysSection",
  sectionHeading: "sectionHeading", sectionKicker: "sectionKicker", textLink: "textLink", valueCopy: "valueCopy",
  valuesSection: "valuesSection",
} as const;

async function RedirectIfSignedIn() {
  if (await getViewer()) redirect("/feed");
  return null;
}

async function LiveOpportunities({ emptyText }: { emptyText: string }) {
  await connection();
  // The landing page is only shown to signed-out visitors (RedirectIfSignedIn).
  const items = await latestOpportunities(null, 3);
  if (items.length === 0) return <p className={styles.emptyOpportunities}>{emptyText}</p>;
  return <ul className={styles.opportunityList}>{items.map((opportunity) => <li key={opportunity.id}><OpportunityRow opportunity={opportunity} /></li>)}</ul>;
}

/** Portrait files, in the order of `landing.avatarAlts` in the catalogs. */
const avatars = ["apicultora-ambar", "flor-de-lavanda", "oculos-dourados", "chapeu-de-palha", "bandana-verde", "oculos-terracota", "lenco-lilas", "trancas-e-acafrao"] as const;

const pathwayIcons = [UserRound, FolderGit2, Building2, Megaphone];
const journeyIcons = [Search, Sparkles, MessagesSquare, Handshake];

/** Cover files, in the order of `landing.covers` in the catalogs. */
const covers = ["costa-ao-entardecer", "lagoa-ao-amanhecer", "estufa-de-azulejos", "olival-a-hora-azul"] as const;

/** Every word comes from the request's catalog, so the page streams in behind the boundary in LandingPage. */
async function LandingContent() {
  const { t } = await getI18n();
  const l = t.landing;
  const avatarAlt = (index: number) => l.avatarAlts[index] ?? "";
  return <>
    <section className={styles.hero}>
      <div className={`site-container ${styles.heroGrid}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><span aria-hidden>✦</span> {l.eyebrow}</p>
          <h1>{rich(l.heading, { emphasis: <em>{l.headingEmphasis}</em> })}</h1>
          <p className={styles.heroLead}>{l.lead}</p>
          <div className={styles.heroActions}>
            <ButtonLink href="/signup">{l.joinHive} <ArrowRight className="size-4" aria-hidden /></ButtonLink>
            <ButtonLink href="/discover" variant="secondary">{l.explore}</ButtonLink>
          </div>
          <ul className={styles.heroPromises} aria-label={l.promisesLabel}>
            {l.promises.map((promise) => <li key={promise}><Check aria-hidden /> {promise}</li>)}
          </ul>
        </div>
        <div className={styles.heroWorld} role="group" aria-label={l.worldLabel}>
          <div className={styles.heroLandscape}><Image src="/brand/colmeia/capas/estufa-de-azulejos.webp" alt={l.heroImageAlt} fill priority sizes="(max-width: 900px) 100vw, 50vw" /></div>
          <div className={styles.heroNote}><span>{l.noteKicker}</span><strong>{l.noteTitle}</strong></div>
          <div className={styles.avatarGathering}>
            {avatars.slice(0, 5).map((name, index) => <Image key={name} src={`/brand/colmeia/avatares/${name}.webp`} alt={avatarAlt(index)} width={86} height={86} priority={index < 3} />)}
            <span>{l.roomForYou}</span>
          </div>
          <BeeMascot className={styles.heroBee} />
        </div>
      </div>
      <div className={styles.heroTicker} aria-hidden="true"><div>{l.ticker.map((word, index) => <Fragment key={word}>{index > 0 && <i>✦</i>}<span>{word}</span></Fragment>)}</div></div>
    </section>

    <section className={`site-container ${styles.liveSection}`} aria-labelledby="open-doors">
      <div className={styles.liveIntro}>
        <p className={styles.sectionKicker}>{l.liveKicker}</p><h2 id="open-doors">{l.liveTitle}</h2>
        <p>{l.liveBody}</p>
        <Link href="/opportunities" className={styles.textLink}>{l.seeAll} <ArrowUpRight aria-hidden /></Link>
      </div>
      <div className={styles.opportunityBoard}>
        <div className={styles.boardTopline}><span>{l.boardTitle}</span><span className={styles.livePulse}>{l.live}</span></div>
        <Suspense fallback={<div className={styles.boardSkeleton}><Skeleton className="h-52 w-full" /></div>}><LiveOpportunities emptyText={l.noOpportunities} /></Suspense>
      </div>
    </section>

    <section className={styles.pathwaysSection} aria-labelledby="many-ways"><div className="site-container">
      <div className={styles.sectionHeading}><div><p className={styles.sectionKicker}>{l.pathwaysKicker}</p><h2 id="many-ways">{l.pathwaysTitle}</h2></div><p>{l.pathwaysBody}</p></div>
      <div className={styles.pathwayList}>{l.pathways.map((pathway, index) => {
        const Icon = pathwayIcons[index] ?? UserRound;
        return <article key={pathway.title} className={styles.pathway}><span className={styles.pathwayNumber}>0{index + 1}</span><Icon aria-hidden /><div><p>{pathway.label}</p><h3>{pathway.title}</h3><span>{pathway.body}</span></div><ArrowUpRight aria-hidden /></article>;
      })}</div>
    </div></section>

    <section className={`site-container ${styles.journeySection}`} aria-labelledby="how-it-works">
      <div className={styles.journeyArt}><Image src="/brand/hive-rail.webp" alt={l.journeyImageAlt} fill sizes="(max-width: 800px) 100vw, 32vw" /></div>
      <div className={styles.journeyContent}><p className={styles.sectionKicker}>{l.journeyKicker}</p><h2 id="how-it-works">{l.journeyTitle}</h2><p className={styles.journeyLead}>{l.journeyLead}</p>
        <ol className={styles.journeyList}>{l.journey.map((step, index) => {
          const Icon = journeyIcons[index] ?? Search;
          return <li key={step.title}><span>0{index + 1}</span><Icon aria-hidden /><div><h3>{step.title}</h3><p>{step.body}</p></div></li>;
        })}</ol>
      </div>
    </section>

    <section className={styles.artSection} aria-labelledby="made-by-community"><div className="site-container">
      <div className={styles.artHeading}><div><p className={styles.sectionKicker}>{l.artKicker}</p><h2 id="made-by-community">{l.artTitle}</h2></div><div className={styles.avatarCloud} role="group" aria-label={l.avatarsLabel}>{avatars.map((name, index) => <Image key={name} src={`/brand/colmeia/avatares/${name}.webp`} alt={avatarAlt(index)} width={64} height={64} />)}</div></div>
      <div className={styles.coverMosaic}>{covers.map((name, index) => <figure key={name}><Image src={`/brand/colmeia/capas/${name}.webp`} alt={l.covers[index]?.alt ?? ""} fill sizes="(max-width: 700px) 100vw, 33vw" /><figcaption>{l.covers[index]?.caption}</figcaption></figure>)}</div>
    </div></section>

    <section className={`site-container ${styles.valuesSection}`} aria-labelledby="built-for-trust">
      <div><p className={styles.sectionKicker}>{l.trustKicker}</p><h2 id="built-for-trust">{l.trustTitle}</h2></div>
      <div className={styles.valueCopy}><p>{l.trustBody}</p><ul>{l.trustPoints.map((point) => <li key={point}><Check aria-hidden /> {point}</li>)}</ul></div>
    </section>

    <section className={styles.closingSection}><div className={`site-container ${styles.closingInner}`}>
      <div><p className={styles.sectionKicker}>{l.closingKicker}</p><h2>{l.closingLines.map((line) => <Fragment key={line}>{line}<br /></Fragment>)}<em>{l.closingEmphasis}</em></h2><div className={styles.heroActions}><ButtonLink href="/signup">{l.createProfile} <ArrowRight className="size-4" aria-hidden /></ButtonLink><ButtonLink href="/login" variant="secondary">{t.common.signIn}</ButtonLink></div></div>
      <div className={styles.closingMark}><BeeMascot decorative={false} alt={l.mascotAlt} /><p><Compass aria-hidden /> {l.meetBia}</p></div>
    </div></section>
  </>;
}

export default function LandingPage() {
  return <div className="landing">
    <Suspense fallback={null}><RedirectIfSignedIn /></Suspense>
    <Suspense fallback={<section className={styles.hero} aria-busy="true" />}><LandingContent /></Suspense>
  </div>;
}
