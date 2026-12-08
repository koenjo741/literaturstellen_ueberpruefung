import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const publicDir = path.resolve(import.meta.dirname, "..", "public");
const htmlPath = path.join(publicDir, "index.html");
const htmlContent = fs.readFileSync(htmlPath, "utf8");

const CORE_MODULES = [
  "js/text-utils.js",
  "js/parser.js",
  "js/evaluator.js",
  "js/api-client.js",
  "js/verifier.js",
  "js/pdf-extractor.js",
];

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  Date,
  Int32Array,
  Map,
  Set,
  Promise,
  DOMException,
  encodeURIComponent,
  URLSearchParams,
};
sandbox.globalThis = sandbox;
const vmContext = vm.createContext(sandbox);
for (const rel of CORE_MODULES) {
  const fullPath = path.join(publicDir, rel);
  const code = fs.readFileSync(fullPath, "utf8");
  vm.runInContext(code, vmContext, { filename: rel });
}

const { TextUtils, ReferenceParser, Evaluator, ApiClient, Verifier, PdfExtractor } = sandbox.LitChecker;

test("TextUtils.formatVerdictLine produces exact required output format", () => {
  assert.equal(TextUtils.formatVerdictLine(1, true), "001 --- OK");
  assert.equal(TextUtils.formatVerdictLine(14, false), "014 --- Manuell nachprüfen!");
  assert.equal(TextUtils.formatVerdictLine(105, true), "105 --- OK");
  assert.equal(TextUtils.formatVerdictLine(1000, false), "1000 --- Manuell nachprüfen!");
});

test("TextUtils.normalize handles diacritics and special European characters", () => {
  assert.equal(TextUtils.normalize("Östgren & Straße (Ångström, Łódź)"), "ostgren strasse angstrom lodz");
  assert.equal(TextUtils.normalize("Sørensen – Æther"), "sorensen aether");
});

test("TextUtils.titleSimilarity detects exact, substring, and divergent titles", () => {
  assert.equal(
    TextUtils.titleSimilarity("Machine Learning in Medicine", "machine learning in medicine!"),
    1.0
  );
  assert.equal(
    TextUtils.titleSimilarity(
      "AI agent in healthcare",
      "AI agent in healthcare: applications, evaluations, and future directions"
    ),
    0.95
  );
  const diffSim = TextUtils.titleSimilarity(
    "Erfundene Studie über Quanten-Homöopathie",
    "Dermatologist-level classification of skin cancer with deep neural networks"
  );
  assert.ok(diffSim < 0.4, `Expected low similarity, got ${diffSim}`);
});

test("ReferenceParser parses Vancouver numbered references, parentheses in DOI, and arXiv", () => {
  const input = [
    "1.\tGommers J, Hernström V. Interval cancer in the MASAI study. Lancet 2026; 407(10527):505–14. doi: 10.1016/S0140-6736(25)02464-X.",
    "9.\tLiu Z, Guo R et al. RAAR: Retrieval Augmented Agentic Reasoning: arXiv; 2026. Verfügbar unter: https://arxiv.org/abs/2601.04853.",
    "14.\tVaswani A, Shazeer N et al. Attention Is All You Need. In: Advances in Neural Information Processing Systems 30; 2017. S. 5998–6008.",
  ].join("\n");

  const entries = ReferenceParser.parse(input);
  assert.equal(entries.length, 3);

  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].doi, "10.1016/S0140-6736(25)02464-X");
  assert.equal(entries[0].year, 2026);
  assert.equal(entries[0].firstAuthor, "Gommers");
  assert.equal(entries[0].title, "Interval cancer in the MASAI study");

  assert.equal(entries[1].num, 9);
  assert.equal(entries[1].arxivId, "2601.04853");
  assert.equal(entries[1].s2Id, "ARXIV:2601.04853");
  assert.equal(entries[1].title, "RAAR: Retrieval Augmented Agentic Reasoning");

  assert.equal(entries[2].num, 14);
  assert.equal(entries[2].doi, null);
  assert.equal(entries[2].arxivId, null);
  assert.equal(entries[2].title, "Attention Is All You Need");
  assert.equal(entries[2].year, 2017);
  assert.equal(entries[2].firstAuthor, "Vaswani");
});

test("ReferenceParser parses bracketed numbers and unnumbered APA bibliographies", () => {
  const bracketed = "[7] Schulz PJ, Nakamoto K. The perils of misinformation. Nat Rev Nephrol 2022. doi: 10.1038/s41581-021-00534-z.";
  const bEntries = ReferenceParser.parse(bracketed);
  assert.equal(bEntries.length, 1);
  assert.equal(bEntries[0].num, 7);
  assert.equal(bEntries[0].doi, "10.1038/s41581-021-00534-z");

  const apa = [
    "Rajkomar, A., Dean, J., & Kohane, I. (2019). Machine Learning in Medicine. New England Journal of Medicine, 380(14), 1347-1358. https://doi.org/10.1056/NEJMra1814259",
    "",
    "Weiner, S. J. (2022). Contextualizing care: An essential and measurable clinical competency. Patient Education and Counseling, 105(3), 594-598.",
  ].join("\n");

  const apaEntries = ReferenceParser.parse(apa);
  assert.equal(apaEntries.length, 2);
  assert.equal(apaEntries[0].num, 1);
  assert.equal(apaEntries[0].year, 2019);
  assert.equal(apaEntries[0].firstAuthor, "Rajkomar");
  assert.equal(apaEntries[0].title, "Machine Learning in Medicine");
  assert.equal(apaEntries[0].doi, "10.1056/NEJMra1814259");

  assert.equal(apaEntries[1].num, 2);
  assert.equal(apaEntries[1].year, 2022);
  assert.equal(apaEntries[1].firstAuthor, "Weiner");
  assert.equal(apaEntries[1].title, "Contextualizing care: An essential and measurable clinical competency");
});

test("Evaluator flags hallucinated titles, wrong years, and wrong authors", () => {
  const entry = {
    num: 1,
    title: "Dermatologist-level classification of skin cancer with deep neural networks",
    year: 2017,
    firstAuthor: "Esteva",
  };

  const goodCand = {
    source: "Semantic Scholar",
    titles: ["Dermatologist-level classification of skin cancer with deep neural networks"],
    years: new Set([2017]),
    authors: ["Andre Esteva", "Brett Kuprel"],
  };
  assert.equal(Evaluator.evaluate(entry, goodCand, "Semantic Scholar").ok, true);

  // Within +/- 1 year tolerance -> still OK
  const yearTolCand = { ...goodCand, years: new Set([2018]) };
  assert.equal(Evaluator.evaluate(entry, yearTolCand, "Semantic Scholar").ok, true);

  // Wrong year (>1 year off) -> flagged
  const badYear = Evaluator.evaluate(entry, { ...goodCand, years: new Set([2022]) }, "Semantic Scholar");
  assert.equal(badYear.ok, false);
  assert.equal(badYear.status, "jahr_abweichend");

  // Wrong author -> flagged
  const badAuthor = Evaluator.evaluate(entry, { ...goodCand, authors: ["John Doe"] }, "Semantic Scholar");
  assert.equal(badAuthor.ok, false);
  assert.equal(badAuthor.status, "autor_abweichend");

  // Wrong title -> flagged
  const badTitle = Evaluator.evaluate(
    entry,
    { ...goodCand, titles: ["Completely unrelated paper about quantum computing"] },
    "Semantic Scholar"
  );
  assert.equal(badTitle.ok, false);
  assert.equal(badTitle.status, "titel_abweichend");
});

test("Verifier uses S2 primarily and falls back cleanly to Crossref on 404/429", async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.includes("api.semanticscholar.org")) {
      return {
        status: 404,
        headers: new Map(),
        json: async () => ({}),
      };
    }
    if (url.includes("api.crossref.org")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          message: {
            title: ["Machine Learning in Medicine"],
            issued: { "date-parts": [[2019, 4, 4]] },
            author: [{ given: "Alvin", family: "Rajkomar" }],
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "test-key", fetchImpl: mockFetch });
  client.sleep = async () => { }; // fast test

  const [entry] = ReferenceParser.parse(
    "2. Rajkomar A, Dean J, Kohane I. Machine Learning in Medicine. NEJM 2019. doi: 10.1056/NEJMra1814259."
  );

  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "Crossref");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("api.semanticscholar.org/graph/v1/paper/DOI%3A10.1056"));
  assert.ok(calls[1].includes("api.crossref.org/works/10.1056"));
});

test("Evaluator.bestByTitle prefers matching year and author on identical titles", () => {
  const entry = {
    num: 3,
    title: "Attention Is All You Need",
    year: 2017,
    firstAuthor: "Vaswani",
  };
  const reprint2025 = {
    source: "Crossref",
    titles: ["Attention Is All You Need"],
    years: new Set([2025]),
    authors: ["Some Other Author"],
  };
  const original2017 = {
    source: "Crossref",
    titles: ["Attention Is All You Need"],
    years: new Set([2017]),
    authors: ["Ashish Vaswani", "Noam Shazeer"],
  };
  const chosen = Evaluator.bestByTitle(entry, [reprint2025, original2017]);
  assert.equal(chosen, original2017);
});

test("ReferenceParser handles Nature Medicine PDF page 4 (line-wrapped DOIs, short citations, noise lines)", () => {
  const naturePage4 = `
References
1. Utah Office of Artificial Intelligence Policy. UTAH
https://go.nature.com/48bEjFJ (2026).
2. Ehsan, U. et al. Proc. 2026 CHI Conference on Human
Factors in Computing Systems https://doi.org/10.1145/
3772318.3791081 (2026).
3. Wilson, C. ABC News https://go.nature.com/48JcpkE
(24 September 2026).
4. Zhang, H. G. et al. Science 394, eaeg6779 https://doi.org/
10.1126/science.aeg6779 (2026).
5. Collaco, B. G. et al. npj Digit. Med. 9, 345 https://doi.org/
10.1038/s41746-026-02517-5 (2026).
6. Department of Planning, Development and Information.
National Health Commission of the People’s Republic of
China https://go.nature.com/4esxAeh (4 November 2025).
7. Singapore Infocomm Media Development Authority. IM
https://go.nature.com/4C8nQQy (22 January 2026).
8. Singapore Infocomm Media Development Authority. IM
https://go.nature.com/4j8brV1 (14 October 2026).
9. Bedi, S. et al. Preprint at https://doi.org/10.48550/
arxiv.2604.09937 (2026).
Fig. 3 | Who is in control? Hospitals are already using AI tools to coordinate patient care.
CREDIT: OCTAVIO JONES/TAMPA BAY TIM
`;

  const entries = ReferenceParser.parse(naturePage4);
  assert.equal(entries.length, 9);

  // #1 Web link
  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].url, "https://go.nature.com/48bEjFJ");
  assert.equal(entries[0].year, 2026);

  // #2 Line-wrapped DOI + Proc. short citation
  assert.equal(entries[1].num, 2);
  assert.equal(entries[1].doi, "10.1145/3772318.3791081");
  assert.equal(entries[1].firstAuthor, "Ehsan");
  assert.equal(entries[1].year, 2026);
  assert.equal(entries[1].isShortCitation, true);
  assert.equal(entries[1].title, null);

  // #3 Date inside parentheses (24 September 2026)
  assert.equal(entries[2].num, 3);
  assert.equal(entries[2].year, 2026);
  assert.equal(entries[2].url, "https://go.nature.com/48JcpkE");

  // #4 Line-wrapped DOI after doi.org/ + Science short citation
  assert.equal(entries[3].num, 4);
  assert.equal(entries[3].doi, "10.1126/science.aeg6779");
  assert.equal(entries[3].firstAuthor, "Zhang");
  assert.equal(entries[3].year, 2026);
  assert.equal(entries[3].isShortCitation, true);
  assert.equal(entries[3].title, null);

  // #5 npj Digit. Med. short citation
  assert.equal(entries[4].num, 5);
  assert.equal(entries[4].doi, "10.1038/s41746-026-02517-5");
  assert.equal(entries[4].firstAuthor, "Collaco");
  assert.equal(entries[4].year, 2026);
  assert.equal(entries[4].isShortCitation, true);
  assert.equal(entries[4].title, null);

  // #9 DataCite arXiv DOI + trailing Fig. 3 / CREDIT stripped
  assert.equal(entries[8].num, 9);
  assert.equal(entries[8].doi, "10.48550/arxiv.2604.09937");
  assert.equal(entries[8].arxivId, "2604.09937");
  assert.equal(entries[8].s2Id, "ARXIV:2604.09937");
  assert.equal(entries[8].firstAuthor, "Bedi");
  assert.equal(entries[8].year, 2026);
  assert.equal(entries[8].isShortCitation, true);
  assert.equal(entries[8].title, null);
  assert.ok(!entries[8].raw.includes("Fig. 3"), "Figure caption should not bleed into last reference");
});

test("Verifier falls back to DataCite for 10.48550/arxiv DOIs and verifies author+year on short citations", async () => {
  const mockFetch = async (url) => {
    if (url.includes("api.semanticscholar.org") || url.includes("api.crossref.org")) {
      return { status: 404, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.datacite.org/dois/")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          data: {
            attributes: {
              titles: [{ title: "HealthAdminBench: Evaluating Computer-Use Agents" }],
              publicationYear: 2026,
              creators: [{ givenName: "Sujana", familyName: "Bedi" }],
            },
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "test", fetchImpl: mockFetch });
  client.sleep = async () => { };

  const [entry] = ReferenceParser.parse(
    "9. Bedi, S. et al. Preprint at https://doi.org/10.48550/\narxiv.2604.09937 (2026)."
  );
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "DataCite");

  // Fabricated author on same short citation MUST still fail!
  const [fakeEntry] = ReferenceParser.parse(
    "9. Mustermann, M. et al. Preprint at https://doi.org/10.48550/arxiv.2604.09937 (2026)."
  );
  const fakeVerdict = await Verifier.checkEntry(fakeEntry, client, { useCrossrefFallback: true });
  assert.equal(fakeVerdict.ok, false);
  assert.equal(fakeVerdict.status, "autor_abweichend");
});

test("ReferenceParser handles thesis PDF headers, wrapped years/volumes, year ranges in titles, and trailing appendix", () => {
  const thesisText = `
22. April 2026 AK121271  79/105
11. References
1. Wu B, Song F, Han X, et al. Global, regional and national epidemiology of acute
myeloid leukemia (1990-2021): a statistical analysis of incidence, mortality, and
DALYs. Ann Med 2025; 57: 2557507.
22. Skopek R, Palusińska M, Kaczor-Keller K, et al. Choosing the right cell line for acute
myeloid leukemia (AML) research. Int J Mol Sci; 24. Epub ahead of print March 11,
2023. DOI: 10.3390/ijms24065377.
July 2, 2025 Samuel Hammer, BSc.  73/83
98. LoCastro M, Wang Y, Sanapala C, et al. Patient preferences, regret, and health-
related quality of life among older adults with acute myeloid leukemia. Cancer 2023.
123. Gennheimer V, Akhoundova D, Hoffmann M, et al. Adherence to Multidisciplinary Tumor
Board Recommendations. Cancers (Basel);
17. Epub ahead of print April 11, 2025. DOI: 10.3390/cancers17081297.
12. Appendix
12.1. Glossary
AI Artificial intelligence
`;

  const entries = ReferenceParser.parse(thesisText);
  assert.equal(entries.length, 4);

  // #1: Year-range (1990-2021) in title must NOT override publication year 2025
  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].year, 2025);
  assert.equal(entries[0].firstAuthor, "Wu");

  // #22: Wrapped "2023. DOI: ..." stays attached to #22
  assert.equal(entries[1].num, 22);
  assert.equal(entries[1].year, 2023);
  assert.equal(entries[1].doi, "10.3390/ijms24065377");

  // #98: Page header stripped + hyphenated wrap joined cleanly
  assert.equal(entries[2].num, 98);
  assert.ok(entries[2].title.includes("health-related"));
  assert.ok(!entries[2].raw.includes("Samuel Hammer"));

  // #123: Wrapped volume "17. Epub..." stays attached to #123, Appendix stops parsing
  assert.equal(entries[3].num, 123);
  assert.equal(entries[3].year, 2025);
  assert.equal(entries[3].doi, "10.3390/cancers17081297");
  assert.ok(!entries[3].raw.includes("Glossary"));
});

test("ReferenceParser handles German 'u. a.', single-author comma in title, Medline journal year, syllable hyphenation, and PMCID", () => {
  const poljoVoigt = `
14. August 2020   62/67
7. Literaturverzeichnis
2. Kelly T, Yang W, Chen C-S, Reynolds K, He J. Global burden of obesity in 2005
and projections to 2030. Int J Obes 2005. September 2008;32(9):1431–7.
4. Padwal R, Klarenbach S, Wiebe N, Birch D, Karmali S, Manns B, u. a. Bar-
iatric surgery: a systematic review and network meta-analysis of randomized trials. Obes
Rev. 2011;12(8):602–21.
10. Eknoyan G. A History of Obesity, or How What Was Good Became Ugly and Then
Bad. Adv Chronic Kidney Dis. 1. Oktober 2006;13(4):421–7.
11. Rodgers S, Goss A, u. a. JAW WIR-
ING IN TREATMENT OF OBESITY. The Lancet. 11. Juni 1977;309(8024):1221–3.
20. Arterburn DE, Courcoulas AP. Bariatric surgery for obesity and metabolic condi-
tions in adults. The BMJ [Internet]. 27. August 2014 [zitiert 16. Februar 2020];349.
Verfügbar unter: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4707708/
`;

  const entries = ReferenceParser.parse(poljoVoigt);
  assert.equal(entries.length, 5);

  // #2: Int J Obes 2005. September 2008; -> year must be 2008, not 2005
  assert.equal(entries[0].num, 2);
  assert.equal(entries[0].year, 2008);
  assert.equal(entries[0].firstAuthor, "Kelly");

  // #4: German "u. a." + syllable hyphenation "Bar-\niatric" -> "Bariatric"
  assert.equal(entries[1].num, 4);
  assert.equal(entries[1].firstAuthor, "Padwal");
  assert.ok(entries[1].title.startsWith("Bariatric surgery: a systematic review"));
  assert.equal(entries[1].year, 2011);

  // #10: Single author with comma inside title -> firstAuthor must be "Eknoyan", not "Obesity"
  assert.equal(entries[2].num, 10);
  assert.equal(entries[2].firstAuthor, "Eknoyan");
  assert.equal(entries[2].year, 2006);

  // #11: ALL-CAPS syllable break "WIR-\nING" -> "WIRING"
  assert.equal(entries[3].num, 11);
  assert.equal(entries[3].title, "JAW WIRING IN TREATMENT OF OBESITY");

  // #20: PMC URL -> s2Id "PMCID:PMC4707708" + "condi-\ntions" -> "conditions"
  assert.equal(entries[4].num, 20);
  assert.equal(entries[4].pmcId, "PMC4707708");
  assert.equal(entries[4].s2Id, "PMCID:PMC4707708");
  assert.ok(entries[4].title.includes("conditions in adults"));
});

test("ReferenceParser handles NEJM space-hyphens, wrapped page ranges, headers, and JAMA standalone numbers + glued DOIs", () => {
  const nejmSample = `
References
9. Reynolds JC, Grunau BE, Rittenberg -
er JC, Callaway CW. Association between duration of
resuscitation and favorable outcome af -
ter out-of-hospital cardiac arrest. Circulation 2016; 134: 2084-
94.
10. Burns B, Marschner IC, Buscher H, et
al. Expedited transfer from the scene for
refractory out-of-hospital cardiac arrest in
Australia: a prospective, multicentre, par-
allel, open label, randomised clinical tri -
al. Lancet Respir Med 2025; 13: 921-32.
The New England Journal of Medicine is produced by NEJM Group, a division of the Massachusetts Medical Society.
Downloaded from nejm.org at Medizinische Universitaet Wien on December 7, 2026.
n engl j med 395;22 nejm.org December 3, 2026 2200
Prehospital Life Support during Cardiac Arrest
Copyright © 2026 Massachusetts Medical Society.
`;

  const nejmEntries = ReferenceParser.parse(nejmSample);
  assert.equal(nejmEntries.length, 2);
  assert.equal(nejmEntries[0].num, 9);
  assert.equal(nejmEntries[0].year, 2016);
  assert.ok(nejmEntries[0].title.includes("after out-of-hospital"));
  assert.equal(nejmEntries[1].num, 10);
  assert.equal(nejmEntries[1].year, 2025);
  assert.ok(nejmEntries[1].title.includes("clinical trial"));

  const jamaSample = `5.
Pingali \u00A0C\uFEFF, Yankey \u00A0D\uFEFF, Elam-Evans \u00A0LD\uFEFF, \u00A0et al. \u00A0Vaccination coverage among adolescents aged 13-17 years.\u00A0\uFEFF \u00A0MMWR Morb Mortal Wkly Rep. 2026;75(34):530-538. doi:10.15585/mmwr.mm7534a1PubMed, opens in a new tabGoogle Scholar, opens in a new tabCrossref
6.
Iversen \u00A0OE\uFEFF, Miranda \u00A0MJ\uFEFF, \u00A0et al. \u00A0Immunogenicity of the 9-valent HPV vaccine.\u00A0\uFEFF \u00A0JAMA. 2016;316(22):2411-2421. doi:10.1001/jama.2016.17615
ArticlePubMed, opens in a new tabGoogle Scholar, opens in a new tabCrossref
10.
O’Leary \u00A0ST\uFEFF; Committee on Infectious Diseases. \u00A0Recommended childhood immunization schedule.\u00A0\uFEFF \u00A0Pediatrics. 2026;157(3):e2025075754. doi:10.1542/peds.2025-075754PubMed, opens in a new tabGoogle Scholar, opens in a new tabCrossref`;

  const jamaEntries = ReferenceParser.parse(jamaSample);
  assert.equal(jamaEntries.length, 3);
  assert.equal(jamaEntries[0].num, 5);
  assert.equal(jamaEntries[0].doi, "10.15585/mmwr.mm7534a1");
  assert.equal(jamaEntries[0].firstAuthor, "Pingali");
  assert.equal(jamaEntries[1].num, 6);
  assert.equal(jamaEntries[1].doi, "10.1001/jama.2016.17615");
  assert.ok(!jamaEntries[1].raw.includes("ArticlePubMed"));
  assert.equal(jamaEntries[2].num, 10);
  assert.equal(jamaEntries[2].firstAuthor, "O’Leary");
  assert.equal(jamaEntries[2].doi, "10.1542/peds.2025-075754");
});

test("Security: public/ assets contain no hardcoded Semantic Scholar API key", () => {
  assert.equal(sandbox.LitChecker.CONFIG.DEFAULT_S2_API_KEY, "");
  const assetFiles = [
    "index.html",
    "styles.css",
    ...CORE_MODULES,
    "js/app.js",
  ];
  for (const rel of assetFiles) {
    const content = fs.readFileSync(path.join(publicDir, rel), "utf8");
    assert.ok(!content.includes("s2k-"), `Published asset ${rel} must never embed a hardcoded s2k- API key`);
  }
});

test("Netlify Function s2-proxy validates methods and query parameters", async () => {
  const { default: handler, config } = await import("../netlify/functions/s2-proxy.mjs");
  assert.deepEqual(config.path, ["/api/s2/paper", "/api/s2/search"]);

  const postResp = await handler(new Request("https://example.netlify.app/api/s2/paper", { method: "POST" }));
  assert.equal(postResp.status, 405);

  const missingIdResp = await handler(new Request("https://example.netlify.app/api/s2/paper"));
  assert.equal(missingIdResp.status, 400);

  const missingQueryResp = await handler(new Request("https://example.netlify.app/api/s2/search"));
  assert.equal(missingQueryResp.status, 400);
});

test("Verifier falls back to OpenAlex for reports/preprints without Crossref DOI (e.g. Bommasani 2021)", async () => {
  const mockFetch = async (url) => {
    if (url.includes("api.semanticscholar.org")) {
      return { status: 429, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.crossref.org")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          message: {
            items: [
              {
                title: ["Ecosystem Graphs: The Social Footprint of Foundation Models"],
                issued: { "date-parts": [[2023]] },
                author: [{ given: "Rishi", family: "Bommasani" }],
              },
            ],
          },
        }),
      };
    }
    if (url.includes("api.openalex.org/works")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          results: [
            {
              title: "On the Opportunities and Risks of Foundation Models",
              publication_year: 2021,
              authorships: [{ author: { display_name: "Rishi Bommasani" } }],
            },
          ],
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };

  const [entry] = ReferenceParser.parse(
    "20. Bommasani R, Hudson DA, Adeli E, Altman R, Arora S, Arx S von et al. On the Opportunities and Risks of Foundation Models. Stanford, CA, USA: Center for Research on Foundation Models (CRFM), Stanford University; 2021. Verfügbar unter: https://crfm.stanford.edu/report.html."
  );

  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "OpenAlex-Titelsuche");
});

test("ReferenceParser handles unnumbered multi-line APA 7 PDFs without blank lines (Zeitschrift für Psychologie)", () => {
  const apaPdf = `
References
References marked with * were included in the meta-analysis.
*Barlas, Z. (2019). When robots tell you what to do: Sense of agency
in human-and robot-guided actions. Consciousness and Cogni-
tion, 75, Article 102819. https://doi.org/10.1016/j.concog.
2019.102819
*Churamani, N., Anton, P., Brügger, M., Fließwasser, E., Hummel,
T., Mayer, J., Mustafa, W., Navarro-
Guerrero, N., & Wermter, S.
(2017). The impact of personalisation on human-robot interac-
tion in learning scenarios. https://doi.org/10.1145/
3125739.3125756
Zeitschrift für Psychologie (2022), 230(1), 33–46
42 M. Mara et al., Uncanny Valley Meta-Analysis
Döring, N., Mohseni, M. R., & Walter, R. (2020). Design, use, and
effects of sex dolls and sex robots: Scoping review. https://doi.
org/10.2196/18551
*Lehmann, H., Rojik, A., & Hoffmann, M. (2020, September).
Should a small robot have a small personal space? https://arxiv.org/abs/2009.01818
Van den Noortgate, W., López-López, J. A., & Sánchez-Meca, J. (2013).
Three-level meta-analysis of dependent effect sizes. https://doi.org/10.3758/s13428-012-0261-6
History
Received February 24, 2021
`;

  const entries = ReferenceParser.parse(apaPdf);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].firstAuthor, "Barlas");
  assert.equal(entries[0].doi, "10.1016/j.concog.2019.102819");
  assert.equal(entries[1].firstAuthor, "Churamani");
  assert.equal(entries[1].year, 2017);
  assert.equal(entries[1].doi, "10.1145/3125739.3125756");
  assert.equal(entries[2].firstAuthor, "Döring");
  assert.equal(entries[2].doi, "10.2196/18551");
  assert.equal(entries[3].firstAuthor, "Lehmann");
  assert.equal(entries[3].year, 2020);
  assert.equal(entries[3].arxivId, "2009.01818");
  assert.equal(entries[4].firstAuthor, "Noortgate");
  assert.equal(entries[4].doi, "10.3758/s13428-012-0261-6");
});

test("ReferenceParser handles Elsevier/IEEE [N] Initials-Surname comma-separated style and locks numbering style", () => {
  const elsevierPdf = `
References
[1] Y. Lin, Z. Gao, W. Shi, J. Liu, A novel architecture combining oracle with decentralized learning for IIoT, IEEE Internet Things J. 10 (5) (2023) 3774–3785.
[4] P. Zhao, Y. Huang, J. Gao, Federated learning-based collaborative authentication protocol, IEEE Sens. J. 22
(7) (2022) 7385–7398. https://doi.org/10.1109/JSEN.2022.3153495
[10] S.W.-H. et al., Swarm learning for decentralized and confidential clinical machine learning, Nature 594 (2021) 265–270.
[11] E. Shammar, X. Cui, M.A.A. Al-Qaness, Swarm learning: a survey of concepts, applications, and trends, 2024, arXiv preprint arXiv: 2405.00556
Internet of Things 41 (2027) 102167
17
`;

  const entries = ReferenceParser.parse(elsevierPdf);
  assert.equal(entries.length, 4);

  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].firstAuthor, "Lin");
  assert.equal(entries[0].year, 2023);
  assert.equal(entries[0].title, "A novel architecture combining oracle with decentralized learning for IIoT");

  // "(7) (2022)..." must stay attached to [4] because numbering style is locked to "[N]"
  assert.equal(entries[1].num, 4);
  assert.equal(entries[1].firstAuthor, "Zhao");
  assert.equal(entries[1].year, 2022);
  assert.equal(entries[1].doi, "10.1109/JSEN.2022.3153495");

  // "S.W.-H. et al." -> no surname to reject, clean title extracted
  assert.equal(entries[2].num, 10);
  assert.equal(entries[2].firstAuthor, null);
  assert.equal(entries[2].title, "Swarm learning for decentralized and confidential clinical machine learning");

  // Internal commas in title preserved + arXiv ID extracted
  assert.equal(entries[3].num, 11);
  assert.equal(entries[3].firstAuthor, "Shammar");
  assert.equal(entries[3].arxivId, "2405.00556");
  assert.equal(entries[3].title, "Swarm learning: a survey of concepts, applications, and trends");
});

test("ReferenceParser handles The Lancet web copy-paste (bullet-separated authors, standalone titles, Scopus/Full Text links)", () => {
  const lancetPaste = `1.
Hernán, MA ∙ Robins, JM
Using big data to emulate a target trial when a randomized trial is not available
Am J Epidemiol. 2016; 183:758-764
Crossref
PubMed
Google Scholar
2.
Matthews, AA ∙ Danaei, G ∙ Islam, N ∙ et al.
Target trial emulation: applying principles of randomised trials to observational studies
BMJ. 2022; 378, e071108
Scopus (147)
Full Text
Full Text (PDF)
PubMed
Google Scholar
3.
Chen, Y ∙ Lu, Y ∙ Qiu, JM ∙ et al.
MOSAiC: multi-site one-shot aggregation of compressed risk functions
J Am Stat Assoc. 2026;
published online July 8 https://doi.org/10.1080/01621459.2026.2698025
Google Scholar`;

  const entries = ReferenceParser.parse(lancetPaste);
  assert.equal(entries.length, 3);

  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].firstAuthor, "Hernán");
  assert.equal(entries[0].year, 2016);
  assert.equal(
    entries[0].title,
    "Using big data to emulate a target trial when a randomized trial is not available"
  );
  assert.ok(!entries[0].raw.includes("Google Scholar"));

  assert.equal(entries[1].num, 2);
  assert.equal(entries[1].firstAuthor, "Matthews");
  assert.equal(entries[1].year, 2022);
  assert.ok(!entries[1].raw.includes("Scopus (147)"));
  assert.ok(!entries[1].raw.includes("Full Text (PDF)"));

  assert.equal(entries[2].num, 3);
  assert.equal(entries[2].firstAuthor, "Chen");
  assert.equal(entries[2].year, 2026);
  assert.equal(entries[2].doi, "10.1080/01621459.2026.2698025");
});

test("ReferenceParser & Evaluator handle The BMJ web copy-paste (↵ arrows, glued years, Abstract/FREE Full Text, authorless refs)", () => {
  const bmjPaste = [
    "↵Global, Regional, and National Burden of Cardiovascular Diseases and Risk Factors in 204 Countries and Territories, 1990-2023. JACC. 2025;86:2167–243. doi:10.1016/j.jacc.2025.08.015CrossRefPubMedGoogle Scholar",
    "↵Van Gelder IC, Rienstra M, Bunting KV, et al. 2024 ESC Guidelines for the management of atrial fibrillation. Eur Heart J2024;45:3314-414. pmid:39210723. doi:10.1093/eurheartj/ehae176CrossRefPubMedGoogle Scholar",
    "↵Malmo V, Nes BM, Amundsen BH, et al. Aerobic Interval Training Reduces the Burden of Atrial Fibrillation in the Short Term. Circulation2016;133:466-73. doi:10.1161/CIRCULATIONAHA.115.018220Abstract/FREE Full TextGoogle Scholar",
  ].join("\n");

  const entries = ReferenceParser.parse(bmjPaste);
  assert.equal(entries.length, 3);

  assert.equal(entries[0].doi, "10.1016/j.jacc.2025.08.015");
  assert.equal(entries[0].year, 2025);
  const authorlessCand = {
    source: "Crossref",
    titles: [
      "Global, Regional, and National Burden of Cardiovascular Diseases and Risk Factors in 204 Countries and Territories, 1990-2023",
    ],
    years: new Set([2025]),
    authors: ["Gregory A. Roth"],
  };
  assert.equal(Evaluator.evaluate(entries[0], authorlessCand, "Crossref").ok, true);

  assert.equal(entries[1].firstAuthor, "Gelder");
  assert.equal(entries[1].year, 2024);
  assert.equal(entries[1].doi, "10.1093/eurheartj/ehae176");

  assert.equal(entries[2].firstAuthor, "Malmo");
  assert.equal(entries[2].year, 2016);
  assert.equal(entries[2].doi, "10.1161/CIRCULATIONAHA.115.018220");
});

test("ReferenceParser handles PMC bracket badges, dotted initials, and Springer PDF headers/Publisher's Note", () => {
  const pmcPaste = `Selected References
These references are in PubMed. This may not be the complete list of references from this article.
Cech T. R. RNA editing: world's smallest introns? Cell. 1991 Feb 22;64(4):667–669. doi: 10.1016/0092-8674(91)90494-j. [DOI] [PubMed] [Google Scholar]
Blum B., Sturm N. R., Simpson L. Chimeric gRNA-mRNA molecules with oligo(U) tails. Cell. 1991;65(4):543–550. [DOI] [PMC free article] [PubMed] [Google Scholar]`;

  const pmcEntries = ReferenceParser.parse(pmcPaste);
  assert.equal(pmcEntries.length, 2);
  assert.equal(pmcEntries[0].firstAuthor, "Cech");
  assert.equal(pmcEntries[0].title, "RNA editing: world's smallest introns?");
  assert.equal(pmcEntries[0].doi, "10.1016/0092-8674(91)90494-j");
  assert.ok(!pmcEntries[0].raw.includes("[Google Scholar]"));
  assert.equal(pmcEntries[1].firstAuthor, "Blum");
  assert.equal(pmcEntries[1].title, "Chimeric gRNA-mRNA molecules with oligo(U) tails");

  const springerPaste = `References
5. Pludowski P, Grant WB, Pilz S. Vitamin D supplementation: a review of the evidence
K Rapid vitamin D loading to achieve sufficiency in hospitalized orthopedic patients: a retrospective cohort. . .
original article
arguing for a daily dose of 2000 international units. Nutrients. 2024;16(3)391.
Publisher’s Note Springer Nature remains neutral with regard to jurisdictional claims.`;

  const springerEntries = ReferenceParser.parse(springerPaste);
  assert.equal(springerEntries.length, 1);
  assert.equal(springerEntries[0].num, 5);
  assert.equal(springerEntries[0].year, 2024);
  assert.ok(!springerEntries[0].raw.includes("original article"));
  assert.ok(!springerEntries[0].raw.includes("Springer Nature"));
});

test("ReferenceParser & Verifier resolve PubMed PMID (including wrapped PMID lines) via S2 / OpenAlex", async () => {
  const pmidText = `25. McCrum-Gardner E. Which is the correct statistical test to use? Br J Oral Maxillofac Surg. 2008;46(1):38-41. PubMed PMID:
17961892.`;
  const [entry] = ReferenceParser.parse(pmidText);
  assert.equal(entry.num, 25);
  assert.equal(entry.pmid, "17961892");
  assert.equal(entry.s2Id, "PMID:17961892");

  const mockFetch = async (url) => {
    if (url.includes("api.semanticscholar.org")) {
      return { status: 429, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.openalex.org/works/pmid:17961892")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          title: "Which is the correct statistical test to use?",
          publication_year: 2008,
          authorships: [{ author: { display_name: "Evie McCrum-Gardner" } }],
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "OpenAlex (PMID)");
});

test("ReferenceParser strips Chapter/Kapitel running headers, multi-level section headings, and repairs U+FFFD PDF hyphens", () => {
  const dissSample = `Chapter 6
282
6.4 References
6. Musuamba FT, Mourad M, et al. Statistical tools for tacrolimus co\uFFFDadministered during the first month. Br J Clin Pharmacol. 2013;75(5):1277-88.
23. Emoto C, Johnson TN, Hahn D, et al. A Theoretical physiologically-based pharmacokinetic approach to ascertain covariates explaining the
Chapter 6
284
large interpatient variability in tacrolimus disposition. CPT Pharmacometr Syst Pharmacol. 2019;8(5):273-84.`;

  const entries = ReferenceParser.parse(dissSample);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].num, 6);
  assert.ok(entries[0].title.includes("co-administered"));
  assert.equal(entries[1].num, 23);
  assert.ok(!entries[1].title.includes("Chapter 6"));
  assert.ok(entries[1].title.includes("explaining the large interpatient variability"));
});

test("ReferenceParser preserves abbreviations (vs., E. coli) inside titles and strips 'Surname et al' running headers", () => {
  const sample = `REFERENCES
[2] Lund LH, Donal E, et al. Association between cardiovascular vs. non-cardiovascular co-morbidities and outcomes in heart failure. Eur J Heart Fail. 2014;16:992-1001.
[3] Smith AB, Jones CD. Treatment of S. aureus bacteremia in adults. Clin Infect Dis. 2020;70(1):12-19.
[4] Miller K. Role of Vitamin D. Lancet. 2020;395:100-105.
Zabarovskaja et al
[5] Geny B, Eisenmann B, et
al. Transient reduction without normalization. J Thorac Cardiovasc Surg. 1998;115:473-5.`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 4);
  assert.equal(
    entries[0].title,
    "Association between cardiovascular vs. non-cardiovascular co-morbidities and outcomes in heart failure"
  );
  assert.equal(entries[1].title, "Treatment of S. aureus bacteremia in adults");
  assert.equal(entries[2].title, "Role of Vitamin D");
  assert.ok(!entries[2].raw.includes("Zabarovskaja"));
  assert.equal(entries[3].num, 5);
  assert.equal(entries[3].title, "Transient reduction without normalization");
});

test("ReferenceParser handles wrapped year-range continuations (2013-\\n14. http://...) and 'Co.' inside titles", () => {
  const sample = `References
10. NHSBT Transplant Activity in the UK. UK Transplant Registry Activity Report 2013-
14. http://www.organdonation.nhs.uk/statistics/transplant_activity_report/. Accessed 23rd of February 2015.
11. Thiruchelvam PT, Willicombe M. Renal transplantation. Bmj 2011; 343: d7300.
68. Buchner J. Hsp90 & Co. - a holding for folding. Trends Biochem Sci 1999; 24: 136-41.`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 3);
  assert.deepEqual(
    Array.from(entries, (e) => e.num),
    [10, 11, 68]
  );
  assert.ok(entries[0].url && entries[0].url.includes("organdonation.nhs.uk"));
  assert.equal(entries[2].title, "Hsp90 & Co. - a holding for folding");
});

test("ReferenceParser strips EndNote [published Online First: Epub Date]|. from DOIs and handles consortium-colon authors", () => {
  const sample = `1. Murdoch DR, Howie SRC. The global burden of lower respiratory infections. The Lancet. Infectious diseases 2018;18(11):1162-63 doi: 10.1016/S1473-
3099(18)30407-9[published Online First: Epub Date]|.
7. Global Burden of Disease Lower Respiratory Infections Collaborators: Estimates of the global, regional, and national morbidity. The Lancet. Infectious diseases 2018;18(11):1191-210 doi: 10.1016/S1473-3099(18)30310-4[published Online First: Epub Date]|.`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].doi, "10.1016/S1473-3099(18)30407-9");
  assert.equal(entries[0].year, 2018);
  assert.equal(entries[1].doi, "10.1016/S1473-3099(18)30310-4");
  assert.equal(entries[1].title, "Estimates of the global, regional, and national morbidity");
});

test("ReferenceParser normalizes Unicode hyphens (U+2010/U+2011) in words and wrapped page ranges", () => {
  const sample = `25. Morrison, C. D., Berthoud, H. R. Neurobiology of long\u2010term obesity. Nutr Rev. 2007,65:517\u2010
34.`;
  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].num, 25);
  assert.equal(entries[0].year, 2007);
  assert.equal(entries[0].title, "Neurobiology of long-term obesity");
});

test("ReferenceParser repairs wrapped Elsevier PII DOIs (10.1016/S0140-6736\\n(87)91672-2) and preserves N Engl J Med continuation lines", () => {
  const sample = `2. Scott DL, Symmons DP. Long-term outcome of treating rheumatoid arthritis: results after 20 years. Lancet 1987;1:1108–11. https://doi.org/10.1016/S0140-6736
(87)91672-2
6. Edwards JC, Szczepanski L, et al. Efficacy of B-cell-targeted therapy with rituximab in patients with rheumatoid arthritis.
N Engl J Med 2004;350:2572–81. https://doi.org/10.1056/NEJMoa032534`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].doi, "10.1016/S0140-6736(87)91672-2");
  assert.equal(entries[1].doi, "10.1056/NEJMoa032534");
  assert.equal(entries[1].year, 2004);
});

test("ReferenceParser skips post-'et al.' study group names (e.g. 'ATG-Fresenius Trial Group.') before the title", () => {
  const sample = `6. Finke J, Bethge WA, Schmoor C, Ottinger HD, Stelljes M, Zander AR, et al. ATGFresenius Trial Group. Standard graft-versus-host disease prophylaxis with or without anti-T-cell globulin in haematopoietic cell transplantation from matched unrelated donors: a randomised, open-label, multicentre phase 3 trial. Lancet Oncol. 2009;10:855–64.
7. Salmela K, Wramner L, et al. A report of the European Anti-ICAM-1 Renal Transplant Study Group. Transplantation 1999; 67: 729-36.`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].firstAuthor, "Finke");
  assert.equal(entries[0].year, 2009);
  assert.ok(entries[0].title.startsWith("Standard graft-versus-host disease prophylaxis"));
  // #7: Study Group is part of the actual title, followed directly by journal+year -> must NOT be stripped
  assert.equal(entries[1].title, "A report of the European Anti-ICAM-1 Renal Transplant Study Group");
});

test("Verifier falls back to PubMed-Titelsuche (esearch + esummary) when S2/Crossref/OpenAlex miss", async () => {
  const [entry] = ReferenceParser.parse(
    "1. Abbasi M, Chertow G, Hall Y. End-stage Renal Disease. Am Fam Physician 2010; 82: 1512."
  );

  const mockFetch = async (url) => {
    if (url.includes("api.semanticscholar.org")) {
      return { status: 429, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.crossref.org")) {
      return { status: 200, headers: new Map(), json: async () => ({ message: { items: [] } }) };
    }
    if (url.includes("api.openalex.org")) {
      return { status: 200, headers: new Map(), json: async () => ({ results: [] }) };
    }
    if (url.includes("eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({ esearchresult: { idlist: ["21166372"] } }),
      };
    }
    if (url.includes("eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          result: {
            "21166372": {
              title: "End-stage Renal Disease.",
              pubdate: "2010 Dec 15",
              authors: [{ name: "Abbasi M" }, { name: "Chertow G" }, { name: "Hall Y" }],
            },
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "PubMed-Titelsuche");
});

test("Verifier falls back to PubMed (PMID) when S2 and OpenAlex miss a PMID", async () => {
  const [entry] = ReferenceParser.parse(
    "6. Finke J, Bethge WA, et al. Standard graft-versus-host disease prophylaxis. Lancet Oncol. 2009;10:855-64. PubMed PMID: 19695955."
  );

  const mockFetch = async (url) => {
    if (url.includes("api.semanticscholar.org")) {
      return { status: 429, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.openalex.org")) {
      return { status: 404, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          result: {
            "19695955": {
              title: "Standard graft-versus-host disease prophylaxis with or without anti-T-cell globulin.",
              pubdate: "2009 Sep",
              authors: [{ name: "Finke J" }, { name: "Bethge WA" }],
            },
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "PubMed (PMID)");
});

test("PdfExtractor.reconstructPageLines groups same-baseline spans and preserves 2-column reading order", () => {
  const items = [
    // Left column line 1 (y=700)
    { str: "1.", transform: [1, 0, 0, 1, 50, 700], width: 10, hasEOL: false },
    { str: "Smith A.", transform: [1, 0, 0, 1, 65, 700], width: 40, hasEOL: false },
    { str: "First title.", transform: [1, 0, 0, 1, 110, 700], width: 55, hasEOL: true },
    // Left column line 2 (y=685)
    { str: "Lancet 2024;400:1-5.", transform: [1, 0, 0, 1, 50, 685], width: 90, hasEOL: true },
    // Right column jumps back up to y=700
    { str: "2.", transform: [1, 0, 0, 1, 320, 700], width: 10, hasEOL: false },
    { str: "Jones B. Second title.", transform: [1, 0, 0, 1, 335, 700], width: 95, hasEOL: true },
  ];

  const text = PdfExtractor.reconstructPageLines(items);
  assert.equal(text, "1. Smith A. First title.\nLancet 2024;400:1-5.\n2. Jones B. Second title.");
});

test("PdfExtractor.extractReferencesSection skips TOC entries, slices from last heading, and falls back when no heading exists", () => {
  const fullPaper = [
    "Table of Contents\n1. Introduction ...... 1\n9. References ...... 12\n",
    "1. Introduction\nSome body text citing [1] and [2].",
    "9. References\n1. Smith A. First study on biomarkers. Lancet 2020;395:10-20.\n2. Jones B. Second study on therapy. JAMA 2021;325:30-40.",
  ];
  const res = PdfExtractor.extractReferencesSection(fullPaper);
  assert.equal(res.usedSectionSlice, true);
  assert.ok(res.text.startsWith("9. References"));
  assert.ok(!res.text.includes("Some body text"));
  assert.equal(ReferenceParser.parse(res.text).length, 2);

  // Extract without heading -> falls back to full text cleanly
  const noHeading = [
    "12. Cai X, Song H. Population pharmacokinetics. Eur J Pharm Sci. 2020;152:105448.\n13. Zhao CY, Jiao Z. External evaluation. Br J Clin Pharmacol. 2016;81:891-907.",
  ];
  const res2 = PdfExtractor.extractReferencesSection(noHeading);
  assert.equal(res2.usedSectionSlice, false);
  assert.equal(ReferenceParser.parse(res2.text).length, 2);
});

test("PdfExtractor recognizes '14. Literature Cited' headings and ReferenceParser extracts PMIDs from pubmed.ncbi.nlm.nih.gov URLs", () => {
  const thesisPages = [
    "Table of contents\n1. Abstract ...... 5\n14. Literature Cited ...... 100\n",
    "1. Abstract\nSome body text.",
    "14. Literature Cited\n1. FARBER S, DIAMOND LK. Temporary remissions in acute leukemia. N Engl J Med 1948; 238(23):787-93.\n30. Kapturczak MH, Meier-Kriesche HU, Kaplan B. Pharmacology of calcineurin antagonists. Transplantation proceedings 2004; 36(2 Suppl):25S-32S. Available from: URL: https://pubmed.ncbi.nlm.nih.gov/15041303/.",
  ];
  const res = PdfExtractor.extractReferencesSection(thesisPages);
  assert.equal(res.usedSectionSlice, true);
  assert.ok(res.text.startsWith("14. Literature Cited"));

  const entries = ReferenceParser.parse(res.text);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].num, 1);
  assert.equal(entries[1].num, 30);
  assert.equal(entries[1].pmid, "15041303");
  assert.equal(entries[1].s2Id, "PMID:15041303");
});

test("Netlify Function url-check enforces SSRF protection and extracts HTML titles", async () => {
  const { default: handler, config, isPublicHttpUrl, extractHtmlTitles } = await import(
    "../netlify/functions/url-check.mjs"
  );
  assert.equal(config.path, "/api/url-check");

  // SSRF blocks
  assert.equal(isPublicHttpUrl("http://localhost:8080/secret"), null);
  assert.equal(isPublicHttpUrl("http://127.0.0.1/admin"), null);
  assert.equal(isPublicHttpUrl("http://169.254.169.254/latest/meta-data/"), null);
  assert.equal(isPublicHttpUrl("http://192.168.1.10/"), null);
  assert.equal(isPublicHttpUrl("http://[::1]/"), null);
  assert.equal(isPublicHttpUrl("file:///etc/passwd"), null);
  assert.ok(isPublicHttpUrl("https://www.fda.gov/drugs/example"));

  // HTTP validation
  const postResp = await handler(new Request("https://example.netlify.app/api/url-check", { method: "POST" }));
  assert.equal(postResp.status, 405);
  const badUrlResp = await handler(
    new Request("https://example.netlify.app/api/url-check?url=http://127.0.0.1/secret")
  );
  assert.equal(badUrlResp.status, 400);

  // HTML title extraction (including stripping "| FDA" suffix)
  const titles = extractHtmlTitles(
    `<html><head><title>FDA approves ruxolitinib for acute graft-versus-host disease | FDA</title></head><body><h1>FDA approves ruxolitinib for acute graft-versus-host disease</h1></body></html>`
  );
  assert.ok(titles.includes("FDA approves ruxolitinib for acute graft-versus-host disease"));
});

test("Verifier verifies live Web-URL sources by page title and flags HTTP 404 or mismatched titles", async () => {
  const [entry] = ReferenceParser.parse(
    "5. FDA approves ruxolitinib for acute graft-versus-host disease. FDA Fri, 2019 Dec 20. Available from: URL: https://www.fda.gov/drugs/fda-approves-ruxolitinib-acute-graft-versus-host-disease."
  );

  const makeMockFetch = (urlCheckPayload) => async (url) => {
    if (url.includes("/api/s2/") || url.includes("api.semanticscholar.org")) {
      return { status: 429, headers: new Map(), json: async () => ({}) };
    }
    if (url.includes("api.crossref.org")) {
      return { status: 200, headers: new Map(), json: async () => ({ message: { items: [] } }) };
    }
    if (url.includes("api.openalex.org")) {
      return { status: 200, headers: new Map(), json: async () => ({ results: [] }) };
    }
    if (url.includes("eutils.ncbi.nlm.nih.gov")) {
      return { status: 200, headers: new Map(), json: async () => ({ esearchresult: { idlist: [] } }) };
    }
    if (url.includes("/api/url-check")) {
      return {
        status: 200,
        headers: new Map([["content-type", "application/json"]]),
        json: async () => urlCheckPayload,
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  // Case 1: Live 200 OK + matching title -> OK (Web-URL)
  const clientOk = new ApiClient({
    apiKey: "",
    fetchImpl: makeMockFetch({
      ok: true,
      httpStatus: 200,
      titles: ["FDA approves ruxolitinib for acute graft-versus-host disease"],
    }),
    useS2Proxy: true,
  });
  clientOk.sleep = async () => { };
  clientOk.s2CooldownUntil = Date.now() + 600000;
  const vOk = await Verifier.checkEntry(entry, clientOk, { useCrossrefFallback: true });
  assert.equal(vOk.ok, true);
  assert.equal(vOk.source, "Web-URL");

  // Case 2: HTTP 404 (link rot) -> WARN with clear 404 message
  const client404 = new ApiClient({
    apiKey: "",
    fetchImpl: makeMockFetch({ ok: false, httpStatus: 404, titles: [] }),
    useS2Proxy: true,
  });
  client404.sleep = async () => { };
  client404.s2CooldownUntil = Date.now() + 600000;
  const v404 = await Verifier.checkEntry(entry, client404, { useCrossrefFallback: true });
  assert.equal(v404.ok, false);
  assert.ok(v404.detail.includes("HTTP 404"));

  // Case 3: Live 200 OK but unrelated page title -> WARN (titel_abweichend)
  const clientMismatch = new ApiClient({
    apiKey: "",
    fetchImpl: makeMockFetch({ ok: true, httpStatus: 200, titles: ["Completely Unrelated Homepage"] }),
    useS2Proxy: true,
  });
  clientMismatch.sleep = async () => { };
  clientMismatch.s2CooldownUntil = Date.now() + 600000;
  const vMismatch = await Verifier.checkEntry(entry, clientMismatch, { useCrossrefFallback: true });
  assert.equal(vMismatch.ok, false);
  assert.equal(vMismatch.status, "titel_abweichend");
});

test("ApiClient.throttle reserves distinct slots under concurrent calls and deduplicates in-flight requests", async () => {
  const recordedWaits = [];
  let fetchCalls = 0;

  const mockFetch = async () => {
    fetchCalls++;
    await new Promise((r) => setTimeout(r, 15));
    return { status: 200, headers: new Map(), json: async () => ({ ok: true }) };
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async (ms) => {
    recordedWaits.push(ms);
  };

  // 3 concurrent throttle calls on the same bucket must reserve distinct staggered slots
  await Promise.all([
    client.throttle("s2", 100),
    client.throttle("s2", 100),
    client.throttle("s2", 100),
  ]);
  assert.equal(recordedWaits.length, 2);
  assert.ok(recordedWaits[0] >= 90 && recordedWaits[0] <= 110, `expected ~100ms, got ${recordedWaits[0]}`);
  assert.ok(recordedWaits[1] >= 190 && recordedWaits[1] <= 210, `expected ~200ms, got ${recordedWaits[1]}`);

  // 3 concurrent identical fetchJson calls must share a single in-flight request
  const [r1, r2, r3] = await Promise.all([
    client.fetchJson("https://api.crossref.org/works/10.1000/dedup", { bucket: "crossref" }),
    client.fetchJson("https://api.crossref.org/works/10.1000/dedup", { bucket: "crossref" }),
    client.fetchJson("https://api.crossref.org/works/10.1000/dedup", { bucket: "crossref" }),
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
});

test("Verifier.checkEntries runs with bounded concurrency, respects AbortSignal, and returns sorted results", async () => {
  const entries = [1, 2, 3, 4, 5, 6].map((num) => ({
    num,
    raw: `${num}. Author${num}. Clinical evaluation of study protocol number ${num}. 2020.`,
    doi: `10.1000/test.${num}`,
    s2Id: `DOI:10.1000/test.${num}`,
    title: `Clinical evaluation of study protocol number ${num}`,
    year: 2020,
    firstAuthor: `Author${num}`,
  }));

  let active = 0;
  let maxActive = 0;
  const mockClient = {
    lookupS2ById: async (s2Id) => {
      active++;
      if (active > maxActive) maxActive = active;
      const num = parseInt(s2Id.split(".").pop(), 10);
      // Earlier entries take slightly longer so completions happen out of order
      await new Promise((r) => setTimeout(r, (7 - num) * 8));
      active--;
      return {
        source: "Semantic Scholar",
        titles: [`Clinical evaluation of study protocol number ${num}`],
        years: new Set([2020]),
        authors: [`Author${num}`],
      };
    },
  };

  let callbacks = 0;
  const results = await Verifier.checkEntries(entries, mockClient, {
    concurrency: 3,
    useCrossrefFallback: false,
    onResult: () => {
      callbacks++;
    },
  });

  assert.equal(maxActive, 3);
  assert.equal(callbacks, 6);
  assert.deepEqual(
    Array.from(results, (r) => r.entry.num),
    [1, 2, 3, 4, 5, 6]
  );
  assert.ok(results.every((r) => r.verdict.ok));

  // Verify AbortSignal stops execution cleanly
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => Verifier.checkEntries(entries, mockClient, { concurrency: 3, signal: controller.signal }),
    (err) => err && err.name === "AbortError"
  );
});

test("ReferenceParser ignores access/cited dates ([cited 2023 Jul 31]) when extracting publication year", async () => {
  const raw = `1. Dickinson AM. Graft-versus-Leukemia Effect Following Hematopoietic Stem Cell
Transplantation for Leukemia [cited 2023 Jul 31]. Available from: URL:
https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5461268/pdf/fimmu-08-00496.pdf`;

  const [entry] = ReferenceParser.parse(raw);
  assert.equal(entry.pmcId, "PMC5461268");
  assert.equal(entry.firstAuthor, "Dickinson");
  assert.equal(entry.year, null);
  assert.equal(
    entry.title,
    "Graft-versus-Leukemia Effect Following Hematopoietic Stem Cell Transplantation for Leukemia"
  );

  // When the API returns the real publication year 2017, evaluation passes as OK but flags missing publication year
  const verdict = Evaluator.evaluate(
    entry,
    {
      source: "Crossref-Titelsuche",
      titles: ["Graft-versus-Leukemia Effect Following Hematopoietic Stem Cell Transplantation for Leukemia"],
      years: new Set([2017]),
      authors: ["Anne M. Dickinson"],
    },
    "Crossref-Titelsuche",
    0.85
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.incomplete, true);
  assert.equal(verdict.incompleteReason, "Publikationsjahr fehlt");
  assert.equal(verdict.status, "unvollstaendig");
  assert.equal(
    TextUtils.formatVerdictLine(entry.num, verdict.ok, verdict.incompleteReason),
    "001 --- OK, aber Zitat unvollständig: Publikationsjahr fehlt"
  );
});

test("ReferenceParser & Verifier handle multi-page Nature Medicine News & Views short citations (with and without DOI)", async () => {
  const sample = `References
1. Jagannath, S. et al. J. Clin. Oncol. 43, 2766–2771 (2025).
2. Mikkilineni, L. et al. Nat. Med. https://doi.org/10.1038/s41591-026-04783-y
(2026).
a b c
Normal intestinum, plasma cell-rich
Fig. 1 | Microenvironmental changes induced by cilta-cel in the intestine.
Panels b and c illustrate key components.
nature medicine
News & views
3. Sainz, T. P. et al. Nat. Med. https://doi.org/10.1038/s41591-026-04731-w (2026).
13. Lin, Y. N. Engl. J. Med. 395, 1233–1236 (2026).
Competing interests
The authors declare no competing interest.`;

  const entries = ReferenceParser.parse(sample);
  assert.equal(entries.length, 4);
  assert.deepEqual(
    Array.from(entries, (e) => e.num),
    [1, 2, 3, 13]
  );

  // #1: title-less short citation without DOI -> volume + firstPage extracted
  assert.equal(entries[0].isShortCitation, true);
  assert.equal(entries[0].title, null);
  assert.equal(entries[0].volume, "43");
  assert.equal(entries[0].firstPage, "2766");
  assert.equal(entries[0].year, 2025);
  assert.equal(entries[0].firstAuthor, "Jagannath");

  // #2: title-less short citation with DOI -> diagram labels stripped, title null, DOI extracted cleanly
  assert.equal(entries[1].isShortCitation, true);
  assert.equal(entries[1].title, null);
  assert.equal(entries[1].doi, "10.1038/s41591-026-04783-y");
  assert.equal(entries[1].year, 2026);
  assert.ok(!entries[1].raw.includes("Normal intestinum"));

  // Even if figure labels are glued on the same line after "(2026).", APA_YEAR_RE must not treat them as title
  const [glued] = ReferenceParser.parse(
    "2. Mikkilineni, L. et al. Nat. Med. https://doi.org/10.1038/s41591-026-04783-y (2026). a b c Normal intestinum, plasma cell-rich Inflamed and PC-depleted microenvironment"
  );
  assert.equal(glued.isShortCitation, true);
  assert.equal(glued.title, null);
  assert.equal(glued.doi, "10.1038/s41591-026-04783-y");
  assert.equal(glued.year, 2026);

  // Verify #1 via mocked PubMed structured short-citation lookup
  const mockFetch = async (url) => {
    if (url.includes("esearch.fcgi") && url.includes("Jagannath") && url.includes("43") && url.includes("2766")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({ esearchresult: { idlist: ["40459151"] } }),
      };
    }
    if (url.includes("esummary.fcgi") && url.includes("40459151")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          result: {
            "40459151": {
              title: "Long-Term (≥5-Year) Remission and Survival After Treatment With Ciltacabtagene Autoleucel.",
              pubdate: "2025 Sep",
              authors: [{ name: "Jagannath S" }],
            },
          },
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const v1 = await Verifier.checkEntry(entries[0], client, { useCrossrefFallback: true });
  assert.equal(v1.ok, true);
  assert.equal(v1.source, "PubMed (Kurzzitat)");
});

test("Verifier falls back to OpenAlex (Kurzzitat) for conference supplement abstracts not indexed in PubMed (e.g. Blood ASH)", async () => {
  const [entry] = ReferenceParser.parse("8. Cheung, J. W. L. et al. Blood 144, 4639–4639 (2024).");
  assert.equal(entry.isShortCitation, true);
  assert.equal(entry.volume, "144");
  assert.equal(entry.firstPage, "4639");
  assert.equal(entry.year, 2024);

  const mockFetch = async (url) => {
    if (url.includes("eutils.ncbi.nlm.nih.gov")) {
      return { status: 200, headers: new Map(), json: async () => ({ esearchresult: { idlist: [] } }) };
    }
    if (url.includes("api.openalex.org/works") && url.includes("biblio.volume%3A144")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          results: [
            {
              title: "Tracking Bone Marrow Regeneration after CAR-T Cell Therapy in Myeloma at Spatial Single-Cell Resolution Reveals Determinants of Prolonged Cytopenia",
              publication_year: 2024,
              authorships: [{ author: { display_name: "Jennifer Wing Lam Cheung" } }],
            },
          ],
        }),
      };
    }
    throw new Error("Unexpected URL: " + url);
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.source, "OpenAlex (Kurzzitat)");
});

test("ReferenceParser repairs space/newline-split Springer DOIs (numeric & word splits), strips XML tags, and Verifier falls back to title search when a DOI is broken", async () => {
  const springerSample = `13. Wang L, Yan Y. A review of pH-responsive organic–inorganic hybrid nanoparticles for RNAi-based therapeutics. Macromol Biosci. 2021;21(9):2100183. https://doi.org/10.1002/mabi.20210 0183.
14. Shin Y, Husni P, Kang K, et al. Recent advances in pH- or/and photo-responsive nanovehicles. Pharmaceutics. 2021;13(5):725. https://doi.org/10.3390/pharmaceut
ics13050725.
15. Ofridam F, Tarhini M, et al. <scp>pH</scp> -sensitive polymers: classification and some fine potential applications. Polym Adv Technol. 2021;32(4):1455–84. https://doi.org/10.1002/pat.5230.
26. Irshad S, Siddiqui B, Rehman A, Farooq RK, Ahmed N. Int J Polym Mater Polym Biomater. 2022;71(6):403–413. https://doi.org/10.1080/00914037.2020.1848829
40. D'Aiuto N, Hochmann J, Millán M, et al. Sci Rep. 2022;12(1):21699. https://doi.org/10.1038/s41598-022-26205-y
90. Liu J, Ai X, Cabral H, et al. Tumor hypoxia-activated combinatorial nanomedicine. Biomaterials. 2021;273:120847. https://doi.org/10.1016/j.bioma
terials.2021.120847.`;

  const parsed = ReferenceParser.parse(springerSample);
  assert.equal(parsed.length, 6);
  assert.equal(parsed[0].doi, "10.1002/mabi.202100183");
  assert.equal(parsed[1].doi, "10.3390/pharmaceutics13050725");
  assert.ok(parsed[2].title.startsWith("pH"));
  assert.ok(!parsed[2].title.includes("<scp>"));
  assert.equal(parsed[3].isShortCitation, true);
  assert.equal(parsed[3].title, null);
  assert.equal(parsed[3].doi, "10.1080/00914037.2020.1848829");
  assert.equal(parsed[4].isShortCitation, true);
  assert.equal(parsed[4].title, null);
  assert.equal(parsed[4].doi, "10.1038/s41598-022-26205-y");
  assert.equal(parsed[5].doi, "10.1016/j.biomaterials.2021.120847");

  // Also test broken/typo DOI falling back to title search -> OK, incomplete (gold)
  const [broken] = ReferenceParser.parse(
    "14. Wang L, Yan Y. A review of pH-responsive organic–inorganic hybrid nanoparticles for RNAi-based therapeutics. Macromol Biosci. 2021;21(9):2100183. https://doi.org/10.1002/mabi.TYPO999."
  );
  const mockFetch = async (url) => {
    if (url.includes("api.crossref.org/works?")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          message: {
            items: [
              {
                title: ["A review of pH-responsive organic–inorganic hybrid nanoparticles for RNAi-based therapeutics"],
                issued: { "date-parts": [[2021]] },
                author: [{ family: "Wang", given: "L" }, { family: "Yan", given: "Y" }],
              },
            ],
          },
        }),
      };
    }
    return { status: 404, headers: new Map(), json: async () => ({}) };
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => { };
  const v = await Verifier.checkEntry(broken, client, { useCrossrefFallback: true });
  assert.equal(v.ok, true);
  assert.equal(v.incomplete, true);
  assert.ok(v.incompleteReason.includes("nicht auflösbar"));
});

test("ReferenceParser strips '; YYYY' from titles and url-check extracts CRAN h2 and PDF metadata titles", async () => {
  const [entry] = ReferenceParser.parse(
    "11. Gruber S. Targeted maximum likelihood estimation; 2025. https://cran.r-project.org/web/packages/tmle/tmle.pdf. Accessed January 14, 2026."
  );
  assert.equal(entry.title, "Targeted maximum likelihood estimation");
  assert.equal(entry.year, 2025);
  assert.equal(entry.url, "https://cran.r-project.org/web/packages/tmle/tmle.pdf");

  const { extractHtmlTitles, extractPdfMetadataTitle } = await import("../netlify/functions/url-check.mjs");
  const cranTitles = extractHtmlTitles("<html><head><title>CRAN: Package tmle</title></head><body><h2>tmle: Targeted Maximum Likelihood Estimation</h2></body></html>");
  assert.ok(cranTitles.includes("Targeted Maximum Likelihood Estimation"));
  const pdfTitles = extractPdfMetadataTitle("%PDF-1.5\n<< /Title (WHO Clinical Guidelines 2025) >>");
  assert.deepEqual(pdfTitles, ["WHO Clinical Guidelines 2025"]);
});

test("Verifier surfaces clear guidance message for unindexed book chapters without DOI", async () => {
  const [entry] = ReferenceParser.parse(
    "3. American College of Surgeons Committee on Trauma. Prehospital trauma care. In: Rotondo MF, Cribari C, Smith RS, eds. Resources for the Optimal Care of the Injured Patient. Chicago, IL: American College of Surgeons; 2014:23–29."
  );

  const mockFetch = async () => ({
    status: 200,
    headers: new Map(),
    json: async () => ({ data: [], message: { items: [] }, results: [], esearchresult: { idlist: [] } }),
  });
  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => {};
  const verdict = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, "nicht_gefunden");
  assert.ok(verdict.detail.includes("Buchkapitel/Sammelband ohne DOI"));
});

test("Evaluator & Verifier flag retracted papers (Crossref [Retracted] & OpenAlex is_retracted) as 'Article retracted!'", async () => {
  const [entry] = ReferenceParser.parse(
    "6. Zhao Y, Wei G. Using an improved PSO-SVM model to recognize and classify the image signals. Complexity 2021; 2021(1):8328532. doi: 10.1155/2021/8328532."
  );

  // Case 1: Crossref returns [Retracted] prefix in title
  const crCand = Evaluator.candidateFromCrossref({
    title: ["[Retracted] Using an Improved PSO-SVM Model to Recognize and Classify the Image Signals"],
    issued: { "date-parts": [[2021, 1]] },
    author: [{ family: "Zhao", given: "Ying" }, { family: "Wei", given: "Guocheng" }],
  });
  const vCr = Evaluator.evaluate(entry, crCand, "Crossref", 0.85);
  assert.equal(vCr.ok, false);
  assert.equal(vCr.retracted, true);
  assert.equal(vCr.status, "retracted");
  assert.equal(TextUtils.formatVerdictLine(6, vCr.ok, "", vCr.retracted), "006 --- Article retracted!");

  // Case 2: OpenAlex returns is_retracted: true even without [Retracted] in title
  const oaCand = Evaluator.candidateFromOpenAlex({
    title: "Using an Improved PSO-SVM Model to Recognize and Classify the Image Signals",
    publication_year: 2021,
    is_retracted: true,
    authorships: [{ author: { display_name: "Ying Zhao" } }],
  });
  const vOa = Evaluator.evaluate(entry, oaCand, "OpenAlex", 0.85);
  assert.equal(vOa.ok, false);
  assert.equal(vOa.retracted, true);
  assert.equal(vOa.status, "retracted");
});

test("Verifier falls back to DataCite-Titelsuche for arXiv/NeurIPS papers when S2 and OpenAlex hit 429", async () => {
  const [entry] = ReferenceParser.parse(
    "3. Vaswani A, Shazeer N, Parmar N, Uszkoreit J, Jones L, Gomez AN et al. Attention Is All You Need. In: Luxburg U von, Guyon I, Bengio S, Hrsg. Advances in Neural Information Processing Systems 30. Long Beach, CA: Curran Associates, Inc.; 2017. S. 5998–6008."
  );

  const mockFetch = async (url) => {
    if (url.includes("api.datacite.org/dois?")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          data: [
            {
              id: "10.48550/arxiv.1706.03762",
              attributes: {
                titles: [{ title: "Attention Is All You Need" }],
                publicationYear: 2017,
                creators: [{ name: "Vaswani, Ashish" }],
              },
            },
          ],
        }),
      };
    }
    return { status: 429, headers: new Map(), json: async () => ({}) };
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => {};
  const v = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(v.ok, true);
  assert.equal(v.source, "DataCite-Titelsuche");
});

test("ReferenceParser extracts Vancouver volume/firstPage and Verifier falls back to PubMed (Band/Seite) for older papers with em-dash/punctuation differences", async () => {
  const [entry] = ReferenceParser.parse(
    "44. Boffard KD, Brooks AJ. Pancreatic trauma—injuries to the pancreas and pancreatic duct. European Journal of Surgery 2000;166(1):4-12."
  );
  assert.equal(entry.volume, "166");
  assert.equal(entry.firstPage, "4");
  assert.equal(entry.year, 2000);
  assert.equal(entry.firstAuthor, "Boffard");

  const mockFetch = async (url) => {
    if (url.includes("esearch.fcgi") && url.includes("166%5BVI%5D") && url.includes("4%5BPG%5D")) {
      return { status: 200, headers: new Map(), json: async () => ({ esearchresult: { idlist: ["10688209"] } }) };
    }
    if (url.includes("esummary.fcgi") && url.includes("10688209")) {
      return {
        status: 200,
        headers: new Map(),
        json: async () => ({
          result: {
            "10688209": {
              title: "Pancreatic trauma--injuries to the pancreas and pancreatic duct.",
              pubdate: "2000 Jan",
              authors: [{ name: "Boffard KD" }, { name: "Brooks AJ" }],
            },
          },
        }),
      };
    }
    return { status: 200, headers: new Map(), json: async () => ({ data: [], message: { items: [] }, results: [], esearchresult: { idlist: [] } }) };
  };

  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: false });
  client.sleep = async () => {};
  const v = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(v.ok, true);
  assert.equal(v.source, "PubMed (Band/Seite)");
});

test("ReferenceParser strips generational suffixes (III, II, Jr., Sr.) when extracting firstAuthor", () => {
  const entries = ReferenceParser.parse(
    [
      "30. Bradley III EL. A clinically based classification system for acute pancreatitis. Archives of Surgery 1993;128(5):586.",
      "68. Smith Jr. AB. Clinical outcomes of trauma care. Nature 2020;580:10-15.",
    ].join("\n")
  );
  assert.equal(entries[0].firstAuthor, "Bradley");
  assert.equal(entries[1].firstAuthor, "Smith");
});

test("ReferenceParser & PdfExtractor handle bare space-numbered thesis bibliographies with wrapped numeric lines and DOI tails", () => {
  const pages = [
    "Table of Contents\n23. References ........................ 128",
    [
      "February 10, 2026 k12007368 128/167",
      "23. References",
      "1 Bray F, Laversanne M, Sung H, et al. Global cancer statistics 2022. CA Cancer J Clin 2024; 74: 229–63. https://doi.org/10.3322/caac.21834",
      "2 Hanahan D, Weinberg RA. Hallmarks of cancer: the next generation. Cell 2011; 144: 646–",
      "74. https://doi.org/10.1016/j.cell.2011.02.013",
      "3 Liu S, Wang Y, Feng J, Liu Z, Zhou S. Building an Organ-Wide Macroscopic View of Cancer Hallmarks. Cancer Discov 2024; 14: 2041–46. https://doi.org/10.1158/2159-8290.CD-24-",
      "0833",
      "4 Ó Murchú M, Lin X, Tutty MA, et al. Enhancing cancer radiotherapy efficacy using NanOx.",
      "1 for cancer therapy. Cancer Lett 2024; 611: 217406. https://doi.org/10.1016/j.canlet.2024.217406",
      "5 European Medicines Agency. Scientific recommendations. EMA/140033/2021. https://example.org/file?src=https%3A%2F%",
      "2Fexample.eu%2Fdoc.xlsx (accessed Aug 12, 2025).",
    ].join("\n"),
  ];

  const extracted = PdfExtractor.extractReferencesSection(pages, ReferenceParser);
  assert.equal(extracted.usedSectionSlice, true);

  const entries = ReferenceParser.parse(extracted.text);
  assert.equal(entries.length, 5);
  assert.deepEqual(
    Array.from(entries, (e) => e.num),
    [1, 2, 3, 4, 5]
  );
  assert.equal(entries[1].doi, "10.1016/j.cell.2011.02.013");
  assert.ok(entries[1].raw.includes("646–74."));
  assert.equal(entries[2].doi, "10.1158/2159-8290.CD-24-0833");
  assert.equal(entries[3].firstAuthor, "Murchú");
  assert.equal(entries[3].doi, "10.1016/j.canlet.2024.217406");
  assert.equal(entries[4].url, "https://example.org/file?src=https%3A%2F%2Fexample.eu%2Fdoc.xlsx");
});

test("url-check extracts ClinicalTrials.gov NCT IDs and API v2 titles, and Verifier checks NCT URLs directly", async () => {
  const { extractClinicalTrialsId, extractClinicalTrialsTitles } = await import(
    "../netlify/functions/url-check.mjs"
  );
  assert.equal(
    extractClinicalTrialsId("https://clinicaltrials.gov/study/NCT02296125"),
    "NCT02296125"
  );
  assert.equal(
    extractClinicalTrialsId("https://www.clinicaltrials.gov/ct2/show/nct02296125?term=flaura"),
    "NCT02296125"
  );
  assert.equal(extractClinicalTrialsId("https://example.org/study/NCT02296125"), null);

  const titles = extractClinicalTrialsTitles({
    protocolSection: {
      identificationModule: {
        briefTitle:
          "AZD9291 Versus Gefitinib or Erlotinib in Patients With Locally Advanced or Metastatic Non-small Cell Lung Cancer",
        officialTitle: "A Phase III, Double-blind, Randomised Study...",
        acronym: "FLAURA",
      },
    },
  });
  assert.equal(
    titles[0],
    "AZD9291 Versus Gefitinib or Erlotinib in Patients With Locally Advanced or Metastatic Non-small Cell Lung Cancer"
  );
  assert.ok(titles.includes("A Phase III, Double-blind, Randomised Study..."));

  const [entry] = ReferenceParser.parse(
    "10. AstraZeneca. AZD9291 Versus Gefitinib or Erlotinib in Patients With Locally Advanced or Metastatic Non-small Cell Lung Cancer. NCT02296125. https://clinicaltrials.gov/study/NCT02296125 (accessed Apr 23, 2025)."
  );
  assert.equal(entry.nctId, "NCT02296125");
  const calledUrls = [];
  const mockFetch = async (url) => {
    calledUrls.push(url);
    if (url.includes("/api/url-check") && url.includes("NCT02296125")) {
      return {
        status: 200,
        ok: true,
        headers: new Map(),
        json: async () => ({ ok: true, httpStatus: 200, titles }),
      };
    }
    throw new Error("Should not call academic paper APIs before ClinicalTrials lookup: " + url);
  };
  const client = new ApiClient({ apiKey: "", fetchImpl: mockFetch, useS2Proxy: true });
  client.sleep = async () => {};
  const v = await Verifier.checkEntry(entry, client, { useCrossrefFallback: true });
  assert.equal(v.ok, true);
  assert.equal(v.source, "ClinicalTrials.gov");
  assert.equal(calledUrls.length, 1);

  // Also verify NCT-only citation WITHOUT any URL
  const [entryNoUrl] = ReferenceParser.parse(
    "11. AstraZeneca. AZD9291 Versus Gefitinib or Erlotinib in Patients With Locally Advanced or Metastatic Non-small Cell Lung Cancer. NCT02296125."
  );
  assert.equal(entryNoUrl.nctId, "NCT02296125");
  assert.equal(entryNoUrl.url, null);
  const vNoUrl = await Verifier.checkEntry(entryNoUrl, client, { useCrossrefFallback: true });
  assert.equal(vNoUrl.ok, true);
  assert.equal(vNoUrl.source, "ClinicalTrials.gov");
});
