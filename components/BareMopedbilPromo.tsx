import Image from "next/image";
import { Button } from "@/components/Button";

// Use the published address until baremopedbil.no has active DNS and HTTPS.
export const BARE_MOPEDBIL_URL = "https://bare-mopedbil-utkast.tork91.chatgpt.site";

export function BareMopedbilPromo({ priority = false }: { priority?: boolean }) {
  return (
    <section id="bare-mopedbil" className="section-padding border-y border-white/10" aria-labelledby="bare-mopedbil-heading">
      <div className="container-main grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
        <a href={BARE_MOPEDBIL_URL} className="block overflow-hidden rounded-2xl border border-white/10 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary" aria-label="Se Ligier-modellene hos Bare Mopedbil">
          <Image
            src="/images/mopedbil/tn-ligier-js60-showroom.jpg"
            alt="To sorte Ligier JS60 i et showroom med TN Autopartner-logo"
            width={1024}
            height={1280}
            unoptimized
            sizes="(min-width: 1024px) 560px, 100vw"
            priority={priority}
            className="h-auto w-full"
          />
        </a>
        <div>
          <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-primary">Bare Mopedbil · Salgsstart 1. januar 2027</p>
          <h2 id="bare-mopedbil-heading" className="text-3xl font-semibold tracking-tight text-white md:text-5xl">Ligier. Frihet på fire hjul.</h2>
          <p className="mt-6 text-lg leading-relaxed text-muted">Utforsk JS50 og nye JS60 hos Bare Mopedbil. Se modellene, velg farge og utstyr, og send oss en uforpliktende bestillingsforespørsel.</p>
          <p className="mt-4 leading-relaxed text-muted">Vi kontakter deg for å gå gjennom valgene dine og avtale veien videre. Du møter oss i Moss og Sarpsborg.</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button href={BARE_MOPEDBIL_URL} size="lg">Se Bare Mopedbil</Button>
            <Button href={`${BARE_MOPEDBIL_URL}/bestill/`} variant="outline" size="lg">Velg modell og utstyr</Button>
          </div>
        </div>
      </div>
    </section>
  );
}
