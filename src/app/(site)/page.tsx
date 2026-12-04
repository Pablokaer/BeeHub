import { Suspense } from "react";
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

async function LiveOpportunities() {
  await connection();
  // The landing page is only shown to signed-out visitors (RedirectIfSignedIn).
  const items = await latestOpportunities(null, 3);
  if (items.length === 0) return <p className={styles.emptyOpportunities}>No open opportunities yet. Join the hive and be the first to publish what your project needs.</p>;
  return <ul className={styles.opportunityList}>{items.map((opportunity) => <li key={opportunity.id}><OpportunityRow opportunity={opportunity} /></li>)}</ul>;
}

const avatars = [
  ["apicultora-ambar", "Pixel-art portrait of a beekeeper in amber tones"],
  ["flor-de-lavanda", "Pixel-art portrait with ginger hair and lavender flowers"],
  ["oculos-dourados", "Pixel-art portrait with round golden glasses"],
  ["chapeu-de-palha", "Pixel-art portrait wearing a straw beekeeper hat"],
  ["bandana-verde", "Pixel-art portrait wearing a green bandana"],
  ["oculos-terracota", "Pixel-art portrait with terracotta glasses"],
  ["lenco-lilas", "Pixel-art portrait wearing a lilac scarf"],
  ["trancas-e-acafrao", "Pixel-art portrait with long braids and saffron clothing"],
] as const;

const pathways = [
  { icon: UserRound, label: "Bring a skill", title: "Show the work only you can do", body: "Build a profile around your skills, interests, availability and the kind of collaboration you want next." },
  { icon: FolderGit2, label: "Grow an idea", title: "Give your project a place to gather", body: "Share its stage, technologies, goals, gallery, team and the exact help that would move it forward." },
  { icon: Building2, label: "Open your doors", title: "Connect an organization to its people", body: "Bring startups, companies, associations and communities into the same network as their projects and partners." },
  { icon: Megaphone, label: "Make a need visible", title: "Publish more than a job listing", body: "Find paid collaborators, volunteers, co-founders, mentors, academic partners and service exchanges." },
];

const journey = [
  { icon: Search, number: "01", title: "Discover", body: "Explore people, projects and open opportunities through shared skills, topics and interests." },
  { icon: Sparkles, number: "02", title: "Understand the match", body: "See why something fits, from compatible availability to skills a team is actively looking for." },
  { icon: MessagesSquare, number: "03", title: "Start a conversation", body: "Connect, message or apply as yourself, a project or an organization you represent." },
  { icon: Handshake, number: "04", title: "Build together", body: "Form teams and visible partnerships, then share progress back with the community." },
];

const coverStories = [
  ["costa-ao-entardecer", "Tiled beehives overlooking a turquoise sea at sunset", "Partnerships travel further"],
  ["lagoa-ao-amanhecer", "A wooden apiary and flowers reflected in a lagoon at dawn", "Skills find projects"],
  ["estufa-de-azulejos", "Honey and combs in a tiled greenhouse with lavender and citrus", "Ideas find communities"],
  ["olival-a-hora-azul", "Beehives in a moonlit olive grove during blue hour", "Teams keep growing"],
] as const;

export default function LandingPage() {
  return <div className="landing">
    <Suspense fallback={null}><RedirectIfSignedIn /></Suspense>

    <section className={styles.hero}>
      <div className={`site-container ${styles.heroGrid}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><span aria-hidden>✦</span> A community built for collaboration</p>
          <h1>Good ideas grow when the <em>right people</em> meet.</h1>
          <p className={styles.heroLead}>BeeHub connects people, projects and organizations around something concrete: what they can offer, what they need and what they want to build together.</p>
          <div className={styles.heroActions}>
            <ButtonLink href="/signup">Join the hive <ArrowRight className="size-4" aria-hidden /></ButtonLink>
            <ButtonLink href="/discover" variant="secondary">Explore the community</ButtonLink>
          </div>
          <ul className={styles.heroPromises} aria-label="What you can do on BeeHub">
            <li><Check aria-hidden /> Find collaborators</li><li><Check aria-hidden /> Publish real needs</li><li><Check aria-hidden /> Build lasting partnerships</li>
          </ul>
        </div>
        <div className={styles.heroWorld} role="group" aria-label="A glimpse of the BeeHub community">
          <div className={styles.heroLandscape}><Image src="/brand/colmeia/capas/estufa-de-azulejos.webp" alt="A sunlit tiled greenhouse with honey, lavender, citrus and bees" fill priority sizes="(max-width: 900px) 100vw, 50vw" /></div>
          <div className={styles.heroNote}><span>People + ideas + open doors</span><strong>One living network</strong></div>
          <div className={styles.avatarGathering}>
            {avatars.slice(0, 5).map(([name, alt], index) => <Image key={name} src={`/brand/colmeia/avatares/${name}.webp`} alt={alt} width={86} height={86} priority={index < 3} />)}
            <span>and room for you</span>
          </div>
          <BeeMascot className={styles.heroBee} />
        </div>
      </div>
      <div className={styles.heroTicker} aria-hidden="true"><div><span>CO-FOUNDERS</span><i>✦</i><span>OPEN SOURCE</span><i>✦</i><span>VOLUNTEERING</span><i>✦</i><span>FREELANCE</span><i>✦</i><span>MENTORSHIP</span><i>✦</i><span>PARTNERSHIPS</span></div></div>
    </section>

    <section className={`site-container ${styles.liveSection}`} aria-labelledby="open-doors">
      <div className={styles.liveIntro}>
        <p className={styles.sectionKicker}>Happening now</p><h2 id="open-doors">Open doors into real work</h2>
        <p>These opportunities come directly from the BeeHub community. Browse what people are actively looking for, then find where your experience can make a difference.</p>
        <Link href="/opportunities" className={styles.textLink}>See every opportunity <ArrowUpRight aria-hidden /></Link>
      </div>
      <div className={styles.opportunityBoard}>
        <div className={styles.boardTopline}><span>Latest from the hive</span><span className={styles.livePulse}>Live</span></div>
        <Suspense fallback={<div className={styles.boardSkeleton}><Skeleton className="h-52 w-full" /></div>}><LiveOpportunities /></Suspense>
      </div>
    </section>

    <section className={styles.pathwaysSection} aria-labelledby="many-ways"><div className="site-container">
      <div className={styles.sectionHeading}><div><p className={styles.sectionKicker}>Many ways in</p><h2 id="many-ways">Every contribution has a place in the hive.</h2></div><p>You do not need a company, a polished pitch or a traditional job title. Start with the thing you know, the idea you care about, or the help you need.</p></div>
      <div className={styles.pathwayList}>{pathways.map((pathway, index) => <article key={pathway.title} className={styles.pathway}><span className={styles.pathwayNumber}>0{index + 1}</span><pathway.icon aria-hidden /><div><p>{pathway.label}</p><h3>{pathway.title}</h3><span>{pathway.body}</span></div><ArrowUpRight aria-hidden /></article>)}</div>
    </div></section>

    <section className={`site-container ${styles.journeySection}`} aria-labelledby="how-it-works">
      <div className={styles.journeyArt}><Image src="/brand/hive-rail.webp" alt="A pixel-art path leading through flowers to a welcoming beehive" fill sizes="(max-width: 800px) 100vw, 32vw" /></div>
      <div className={styles.journeyContent}><p className={styles.sectionKicker}>From hello to happening</p><h2 id="how-it-works">Collaboration that explains itself.</h2><p className={styles.journeyLead}>BeeHub makes the path visible, including why a match is relevant and who is acting on behalf of a project or organization.</p>
        <ol className={styles.journeyList}>{journey.map((step) => <li key={step.title}><span>{step.number}</span><step.icon aria-hidden /><div><h3>{step.title}</h3><p>{step.body}</p></div></li>)}</ol>
      </div>
    </section>

    <section className={styles.artSection} aria-labelledby="made-by-community"><div className="site-container">
      <div className={styles.artHeading}><div><p className={styles.sectionKicker}>A world with a face</p><h2 id="made-by-community">Built for real people, made to feel like ours.</h2></div><div className={styles.avatarCloud} role="group" aria-label="Eight illustrated members of the BeeHub community">{avatars.map(([name, alt]) => <Image key={name} src={`/brand/colmeia/avatares/${name}.webp`} alt={alt} width={64} height={64} />)}</div></div>
      <div className={styles.coverMosaic}>{coverStories.map(([name, alt, label]) => <figure key={name}><Image src={`/brand/colmeia/capas/${name}.webp`} alt={alt} fill sizes="(max-width: 700px) 100vw, 33vw" /><figcaption>{label}</figcaption></figure>)}</div>
    </div></section>

    <section className={`site-container ${styles.valuesSection}`} aria-labelledby="built-for-trust">
      <div><p className={styles.sectionKicker}>Designed for trust</p><h2 id="built-for-trust">Your work is more than an algorithm.</h2></div>
      <div className={styles.valueCopy}><p>Recommendations use professional signals you choose to share, such as skills, interests, availability and work preferences. Every match comes with human-readable reasons.</p><ul><li><Check aria-hidden /> Clear privacy controls</li><li><Check aria-hidden /> Explainable recommendations</li><li><Check aria-hidden /> One account, many roles</li><li><Check aria-hidden /> Your data can be exported</li></ul></div>
    </section>

    <section className={styles.closingSection}><div className={`site-container ${styles.closingInner}`}>
      <div><p className={styles.sectionKicker}>The hive is open</p><h2>Bring what you know.<br />Find what you need.<br /><em>Build what comes next.</em></h2><div className={styles.heroActions}><ButtonLink href="/signup">Create your profile <ArrowRight className="size-4" aria-hidden /></ButtonLink><ButtonLink href="/login" variant="secondary">Sign in</ButtonLink></div></div>
      <div className={styles.closingMark}><BeeMascot decorative={false} /><p><Compass aria-hidden /> Meet Bia, your guide through BeeHub.</p></div>
    </div></section>
  </div>;
}
