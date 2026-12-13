import { ArrowDown } from "lucide-react";
import { Card } from "@/components/Card";
import { ContactSection } from "@/components/ContactSection";
import { FadeIn } from "@/components/FadeIn";
import { PageHeader } from "@/components/PageHeader";
import { BareMopedbilPromo } from "@/components/BareMopedbilPromo";
import { SectionTitle } from "@/components/SectionTitle";
import { createPageMetadata } from "@/lib/metadata";

export const metadata = createPageMetadata(
  "Mopedbil fra Ligier",
  "Se Ligier JS50 og JS60 hos Bare Mopedbil. Velg modell, farge og utstyr og send en uforpliktende bestillingsforespørsel. Salgsstart 1. januar 2027.",
  "/mopedbil",
);

const steps = [
  {
    number: "01",
    title: "Fortell oss hva du ser etter",
    text: "Din første bil, en enklere skolevei eller litt mer frihet i hverdagen? Vi hjelper deg med spørsmålene før du bestemmer deg.",
  },
  {
    number: "02",
    title: "Få oversikt over bilene",
    text: "Se modeller, farger og utstyr på Bare Mopedbil. Send en uforpliktende forespørsel, så bekrefter vi pris og levering i tilbudet.",
  },
  {
    number: "03",
    title: "Avtal et besøk",
    text: "Ta kontakt for å avtale visning og eventuell prøvekjøring. Vi hjelper deg i Moss og Sarpsborg.",
  },
];

const questions = [
  {
    title: "Når starter salget?",
    answer: "Salgsstart er 1. januar 2027. Du kan allerede se modellene og sende en uforpliktende bestillingsforespørsel på Bare Mopedbil. Levering avtales i tilbudet.",
  },
  {
    title: "Hvilke merker og modeller tilbyr dere?",
    answer: "Hos Bare Mopedbil finner du Ligier JS50 og JS60. Bestillingssiden viser modellvarianter, farger og utstyr du kan velge mellom.",
  },
  {
    title: "Kan jeg avtale visning eller prøvekjøring?",
    answer: "Ja, ta kontakt med oss, så avtaler vi det når en aktuell bil er tilgjengelig. Vi hjelper deg også med spørsmål om bilen og hva du trenger før en prøvekjøring.",
  },
];

export default function MopedbilPage() {
  return (
    <>
      <PageHeader
        title="Mopedbil fra Ligier"
        subtitle="Se modeller og sett sammen bilen din hos Bare Mopedbil. Salgsstart 1. januar 2027."
      />

      <BareMopedbilPromo priority />

      <section className="section-padding border-y border-white/10 bg-secondary/30" aria-labelledby="start-heading">
        <div className="container-main">
          <div id="start-heading">
            <SectionTitle
              title="Vi hjelper deg i gang"
              subtitle="God veiledning, tydelige svar og en avtale som passer deg."
            />
          </div>
          <div className="grid gap-6 md:grid-cols-3">
            {steps.map((step) => (
              <FadeIn key={step.number}>
                <Card className="h-full p-7 lg:p-8">
                  <span className="text-sm font-semibold tracking-widest text-primary">{step.number}</span>
                  <h3 className="mt-5 text-xl font-semibold">{step.title}</h3>
                  <p className="mt-3 leading-relaxed text-muted">{step.text}</p>
                </Card>
              </FadeIn>
            ))}
          </div>
        </div>
      </section>

      <section className="section-padding border-b border-white/10" aria-labelledby="questions-heading">
        <div className="container-main grid gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
          <div>
            <h2 id="questions-heading" className="text-3xl font-semibold tracking-tight text-white md:text-4xl">
              Lurer du på noe?
            </h2>
            <p className="mt-4 max-w-md text-lg leading-relaxed text-muted">
              Her er status for den nye mopedbilsatsingen vår. Du er alltid
              velkommen til å ta kontakt.
            </p>
          </div>
          <div className="space-y-3">
            {questions.map((question) => (
              <details key={question.title} className="group rounded-2xl border border-white/10 bg-secondary/60 p-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-white [&::-webkit-details-marker]:hidden">
                  {question.title}
                  <ArrowDown size={18} className="shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <p className="mt-4 leading-relaxed text-muted">{question.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <ContactSection
        title="La oss snakke mopedbil"
        subtitle="Spør oss om Ligier, valg av modell og utstyr, eller avtal et besøk."
        initialMessage="Hei! Jeg er interessert i en mopedbil fra Ligier og ønsker mer informasjon."
      />
    </>
  );
}
