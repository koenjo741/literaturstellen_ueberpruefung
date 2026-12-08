(function (global) {
  "use strict";

  const { CONFIG } = global.LitChecker;

  const PAGE_HEADER_PATTERNS = [
    // Seitennummern & Bruch-Paginierung (z. B. "70/83", "Page 12 of 40", "284")
    "\\b\\d{1,3}\\s*\\/\\s*\\d{1,3}\\s*$",
    "^(?:(?:Page|Seite)\\s+)?\\d{1,4}(?:\\s*(?:of|von|\\/)\\s*\\d{1,4})?$",
    // Kapitel-Kopfzeilen in Dissertationen ("Chapter 6", "Kapitel 4 – Diskussion")
    "^(?:Chapter|Kapitel)\\s+\\d+(?:\\s*[|·–—-]\\s*.{1,60})?$",
    // Literaturverzeichnis-Überschriften (Single Source of Truth aus CONFIG)
    CONFIG.REF_HEADING_PATTERN,
    // Meta-Hinweise & Verlagskopfzeilen (APA, Springer, NEJM, Hogrefe, ZfP, Elsevier)
    "^References marked with \\*",
    "^These references are in PubMed\\.",
    "^original article$",
    "^K\\s+.+(?:\\.\\s*\\.\\s*\\.|…)$",
    "^.+(?:\\.\\s*\\.\\s*\\.|…)\\s+K$",
    "^\\d{1,2}\\.\\s+(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|January|February|March|April|May|June|July|August|September|October|November|December)\\s+(?:19|20)\\d{2}\\b",
    "^Downloaded from\\s+\\S+",
    "^The New England Journal of Medicine is produced by\\b",
    "^n engl j med\\s+\\d+;\\d+\\s+nejm\\.org\\b",
    "^(?:©\\s*)?(?:19|20)\\d{2}\\s+The Author\\(s\\)\\.",
    "^license\\s+CC\\s+BY",
    "^https?:\\/\\/econtent\\.hogrefe\\.com\\/doi\\/pdf\\/",
    "^Zeitschrift für Psychologie\\s*\\(\\d{4}\\)",
    "^\\d{1,3}\\s+[A-Z]\\.\\s+\\S+\\s+et al\\.,",
    "^[A-Z]\\.\\s+\\S+\\s+et al\\.(?:,.+\\s+\\d{1,3})?$",
    "^[A-ZÄÖÜ][A-Za-zÄÖÜäöüß'\\-]+\\s+et\\s+al\\.?$",
    "^.{3,50}\\s+\\d{1,4}\\s+\\((?:19|20)\\d{2}\\)\\s+\\d{4,}$",
    "^nature\\s+medicine$",
    "^News\\s*&\\s*views$",
  ];

  const STOP_SECTION_PATTERNS = [
    "Fig\\.?\\s*\\d+\\s*[|.:]",
    "Figure\\s+\\d+\\s*[|.:]",
    "CREDIT:",
    "Copyright\\s*©",
    "Publisher[’']s Note\\b",
    "journal\\s+archive\\s+at\\s+nejm\\.org",
    "Year in review$",
    "History$",
    "Acknowledgments?$",
    "Competing interests$",
    "Conflict of Interest$",
    "Open Data$",
    "ORCID$",
    "(?:\\d+(?:\\.\\d+)*\\.?\\s+)?(?:Appendix|Anhang|List of Figures|List of Tables|Abbildungsverzeichnis|Tabellenverzeichnis|Glossary|Glossar|Curriculum Vitae|Lebenslauf|Eidesstattliche Erklärung|Statutory Declaration)\\b",
  ];

  const COMPOUND_HYPHEN_PREFIXES = new Set([
    "non", "pre", "post", "anti", "multi", "meta", "self", "long", "short", "real", "cross",
    "well", "high", "low", "open", "full", "co", "re", "sub", "bi", "mid", "one", "two", "three",
    "all", "half", "semi", "quasi", "ultra", "micro", "macro", "mini", "auto", "bio", "neuro",
    "cardio", "gastro", "immuno", "onco", "osteo", "psycho", "radio", "socio", "health", "sickle",
    "population", "evidence", "patient", "time", "double", "single", "cell", "gene", "drug",
    "risk", "age", "sex", "dose", "point", "case", "follow", "roux", "en", "ai", "ml", "llm",
    "covid", "sars", "t", "b", "x", "y", "c", "d", "e", "f", "g", "h", "k", "m", "n", "p", "r",
    "s", "v", "w", "z", "hb", "pd", "il", "cd", "tp", "flt", "idh", "npm", "glp",
  ]);

  const STRIP_FOR_YEAR_PATTERNS = [
    /https?:\/\/\S+/gi,
    /\bdoi:\s*\S+/gi,
    /\b10\.\d{4,9}\/\S+/gi,
    /\[\s*(?:cited|accessed|retrieved|abgerufen|stand|zitiert|viewed|last\s+accessed)\b[^\]]*\]/gi,
    /\b(?:cited|accessed|retrieved|abgerufen(?:\s+am)?|last\s+accessed|viewed(?:\s+on)?|zugriff(?:\s+am)?|stand)\s*:?\s*(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?)?(?:[A-Za-zÄÖÜäöüß]{3,12}\.?\s+\d{1,2},?\s+)?(?:19|20)\d{2}(?:\s+[A-Za-zÄÖÜäöüß]{3,12}\.?\s+\d{1,2})?/gi,
    /\b(?:abgerufen(?:\s+am)?|zugriff(?:\s+am)?|stand)\s*:?\s*\d{1,2}\.\d{1,2}\.(?:19|20)\d{2}\b/gi,
  ];

  function stripNonPublicationYearTokens(str) {
    let out = String(str || "");
    for (const re of STRIP_FOR_YEAR_PATTERNS) {
      out = out.replace(re, " ");
    }
    return out;
  }

  function trimUnbalancedParens(str) {
    let out = str;
    while (out.endsWith(")")) {
      const openCount = (out.match(/\(/g) || []).length;
      const closeCount = (out.match(/\)/g) || []).length;
      if (closeCount > openCount) {
        out = out.slice(0, -1);
      } else {
        break;
      }
    }
    return out;
  }

  const ReferenceParser = {
    DOI_RE: /(?:\bdoi:\s*|https?:\/\/(?:dx\.)?doi\.org\/|\b)(10\.\d{4,9}\/[^\s,;[\]|]+)/i,
    ARXIV_RE: /(?:arxiv\.org\/(?:abs|pdf)\/|arXiv:\s*|10\.48550\/arxiv\.)(\d{4}\.\d{4,5})(?:v\d+)?/i,
    PMC_RE: /(?:pmc\/articles\/|\b)(PMC\d{5,9})\b/i,
    PMID_RE: /(?:\bPMID:\s*|pubmed\.ncbi\.nlm\.nih\.gov\/)(\d{5,9})\b/i,
    NCT_RE: /\b(NCT\d{6,10})\b/i,
    URL_RE: /(https?:\/\/[^\s,;)<>]+)/i,
    YEAR_RE: /\b(19\d{2}|20\d{2})\b/,
    APA_YEAR_RE: /\(((?:19|20)\d{2})[a-z]?(?:\/\d{4}|,\s*[A-Za-z]+(?:\s+\d{1,2})?)?\)\.\s+/,
    APA_ENTRY_START_RE: /^(?:\*?\s*(?:(?:[Vv]an|[Vv]on|[Dd]e|[Dd]el|[Dd]er|[Dd]en|[Dd]a|[Dd]i|[Ll]e|[Ll]a)\s+)*[A-ZÄÖÜČŠŽÁÉÍÓÚÀÈÌÒÙ][A-Za-zÄÖÜäöüßČčŠšŽžÁáÉéÍíÓóÚúÀàÈèÌìÒòÙùŁłØøÅå'\-]{1,35},\s+[A-ZÄÖÜ]\.|\*?[A-Z][A-Za-z0-9\s&.\-]{2,50}\.\s*\((?:19|20)\d{2}[a-z]?(?:\/\d{4}|,\s*[A-Za-z]+)?\)\.)/,
    NUMBERED_LINE_RE: /^\s*(?:\[(\d+)\]|(\d+)[.)]|\((\d+)\))\s+(.*)$/,
    STANDALONE_NUM_RE: /^\s*(?:\[(\d+)\]|(\d+)[.)]|\((\d+)\))\s*$/,
    BARE_NUMBERED_LINE_RE: /^\s*(\d{1,4})\s+(?!(?:https?:|doi:|www\.))([\p{L}"„“*][^\n]*)$/u,
    PORTAL_LINE_RE: /^(?:(?:Article|PubMed|Google\s*Scholar|Crossref|Full\s*Text(?:\s*\(PDF\))?|View\s+in\s+Article|Download\s+PDF|PMC|CAS|Web\s*of\s*Science|Scopus(?:\s*\(\d+\))?)(?:,\s*opens in a new tab)?[\s,;|]*)+$/i,
    IEEE_AUTHOR_TOKEN_RE: /^(?:(?:[A-ZÄÖÜ]\.(?:\s*-?\s*[A-ZÄÖÜ]\.)*)\s+(?:(?:van|von|de|del|der|den|da|di|y|al-)\s+)*[A-ZÄÖÜ][A-Za-zÄÖÜäöüß'\-]+|(?:[A-Z]\.(?:[\s-]*[A-Z]\.)*)\s+et\s+al\.|et\s+al\.)$/,
    IEEE_VENUE_START_RE: /^(?:in:|(?:19|20)\d{2}\b|\((?:19|20)\d{2}\)|IEEE\b|ACM\b|Proc\.|Proceedings\b|J\.|Nat\.|Nature\b|Science\b|Sci\.|Lancet\b|Front\.|Appl\.|Inf\.|Future\b|Procedia\b|PeerJ\b|Int\.|Comput\.|arXiv\b|Vol\.|pp\.)/i,
    TITLE_ABBREV_DOT_RE: /\b(?:vs|e\.g|i\.e|st|dr|prof|mr|mrs|ms|no|fig|ca|bzw|co|inc|ltd|corp)\.$/i,
    POST_ET_AL_GROUP_RE: /^(?:(?:on\s+behalf\s+of|for)\s+(?:the\s+)?)?[^.?!:]{2,78}?\b(?:Trial\s+Group|Study\s+Group|Working\s+Group|Collaborative\s+Group|Research\s+Group|Writing\s+Group|Steering\s+Committee|Investigators|Collaborators|Consortium|Network|Task\s+Force|Working\s+Party|Panel|Committee|Group)\.\s+(?=[A-ZÄÖÜ0-9"„“])/i,
    CONSORTIUM_COLON_RE: /^([^.]{5,95}?\b(?:Collaborators|Consortium|Group|Committee|Organization|Organisation|Commission|Association|Society|Institute|Network|Investigators|Initiative|Panel|Board|Task\s+Force))\s*:\s+/i,
    COMPOUND_HYPHEN_PREFIXES,
    PAGE_HEADER_RE: new RegExp(`(?:${PAGE_HEADER_PATTERNS.join("|")})`, "i"),
    STOP_SECTION_RE: new RegExp(`^(?:${STOP_SECTION_PATTERNS.join("|")})`, "i"),

    cleanDoi(rawDoi) {
      let doi = rawDoi.replace(
        /(?:\[(?:published|epub|online|cited|accessed|internet)[\s\S]*$|Abstract(?:\s*\/\s*FREE\s*Full\s*Text)?|FREE\s*Full\s*Text|OpenUrl|Article|PubMed|Google\s*Scholar|Crossref|Full\s*Text|Web\s*of\s*Science|Scopus)[\s\S]*$/i,
        ""
      );
      doi = doi.replace(/[.,;:|[\]]+$/, "");
      return trimUnbalancedParens(doi);
    },

    cleanUrl(rawUrl) {
      return trimUnbalancedParens(rawUrl.replace(/[.,;:]+$/, ""));
    },

    repairWrappedIds(text) {
      return text
        .replace(/^[↵↩↑]+\s*/, "")
        .replace(/([A-Za-zÄÖÜäöüß])\uFFFD([A-Za-zÄÖÜäöüß])/g, "$1-$2")
        .replace(/([A-Za-z])((?:19|20)\d{2})\s*;/g, "$1 $2;")
        .replace(/(https?:\/\/(?:dx\.)?doi\.org\/)\s+(10\.\d{4,9}\/)/gi, "$1$2")
        .replace(/(\b10\.\d{4,9}\/)\s+([a-z0-9][^\s,;)]*)/gi, "$1$2")
        .replace(/(\b10\.\d{4,9}\/[A-Za-z0-9.\-]+)\s+(\(\d{2}\)[0-9A-Za-z][0-9A-Za-z\-]+)/g, "$1$2")
        .replace(/(\b10\.\d{4,9}\/\S*\d)\s+(?!(?:19|20)\d{2}\b)(\d{1,6})(?=[.,;:\s]|$)/g, "$1$2")
        .replace(/(?:\s*\[(?:DOI|PMC free article|PubMed|Google Scholar|CAS|Crossref|Free article)\])+\s*$/gi, "")
        .replace(
          /\s*(?:Abstract(?:\s*\/\s*FREE\s*Full\s*Text)?|FREE\s*Full\s*Text|OpenUrl|Article|PubMed|Google\s*Scholar|Crossref|Web\s*of\s*Science|Scopus(?:\s*\(\d+\))?)(?:,\s*opens in a new tab)?(?:[\s,;|]*(?:Abstract(?:\s*\/\s*FREE\s*Full\s*Text)?|FREE\s*Full\s*Text|OpenUrl|Article|PubMed|Google\s*Scholar|Crossref|Web\s*of\s*Science|Scopus(?:\s*\(\d+\))?)(?:,\s*opens in a new tab)?)*$/gi,
          ""
        )
        .trim();
    },

    SHORT_CITE_VOL_PAGE_RE:
      /^([A-Za-zÀ-ÿ0-9.&'\-\s]{2,55}?)\s+(\d{1,5})(?:\(\d+\))?,\s*([a-z]*\d+)(?:[–-][a-z]*\d+)?\s*(?:\(\s*(?:19|20)\d{2}[a-z]?\s*\))?\.?\s*$/i,

    isShortCitationSegment(segment, hasId = false) {
      const s = (segment || "")
        .replace(/\(\s*(?:19|20)\d{2}[a-z]?\s*\)\.?\s*$/, "")
        .replace(/^[ .;:,]+|[ .;:,]+$/g, "")
        .trim();
      if (!s) return true;
      if (/^(?:preprint|available|verfügbar)\s+(?:at|unter)$/i.test(s)) return true;
      if (/^(?:proc\.|proceedings\b)/i.test(s)) return true;
      if (hasId && s.length <= 85) {
        // Vancouver-Kurzzitat ohne Titel mit DOI: "Journal. 2022;12(1):21699" oder "bioRxiv. 2025;2025–01"
        const vancouverShort = s.match(
          /^([A-Za-zÀ-ÿ0-9.&'\-\s]{2,55}?)\.?\s+(?:19|20)\d{2}\s*;\s*[A-Za-z0-9()\-–:.\s]{1,35}$/
        );
        if (vancouverShort) {
          const journalPart = vancouverShort[1].trim();
          const hasTitleSentenceBeforeJournal = journalPart.split(/\.\s+/).length >= 2 && journalPart.length > 30;
          if (!hasTitleSentenceBeforeJournal && journalPart.split(/\s+/).length <= 7) {
            return true;
          }
        }
      }
      if (hasId && s.length <= 45) {
        const words = s.split(/\s+/);
        const looksLikeJournalAbbrev =
          words.length <= 5 &&
          (/(?:^|\s)[A-Z][a-z]{0,5}\./.test(segment || "") ||
            /^(?:Nature|Science|Lancet|Blood|Cell|BMJ|JAMA|NEJM|PNAS|Brain|Gut|Chest|Stroke|Circulation|Gastroenterology|Hepatology|Leukemia|Neurology|Oncology|Pediatrics|Radiology|Surgery|Transplantation|Immunity|Neuron)$/i.test(
              s
            ));
        if (looksLikeJournalAbbrev) return true;
      }
      const firstSentence = s.split(/\.\s+/)[0] || "";
      const hasLongTitleSentence = firstSentence.split(/\s+/).length >= 5 && /\.\s+[A-Z]/.test(s);
      return !hasLongTitleSentence && this.SHORT_CITE_VOL_PAGE_RE.test(s);
    },

    extractIeeeStyleTitle(rest) {
      const parts = rest.split(/,\s+/);
      if (parts.length < 3 || !this.IEEE_AUTHOR_TOKEN_RE.test(parts[0].trim())) {
        return null;
      }
      let idx = 0;
      while (idx < parts.length && this.IEEE_AUTHOR_TOKEN_RE.test(parts[idx].trim())) {
        idx++;
      }
      if (idx === 0 || idx >= parts.length) return null;

      const titleParts = [];
      let j = idx;
      while (j < parts.length) {
        const seg = parts[j].trim();
        if (
          titleParts.length > 0 &&
          (this.IEEE_VENUE_START_RE.test(seg) ||
            /\b\d+\s*\(\d+\)\s*\((?:19|20)\d{2}\)/.test(seg) ||
            /\b(?:19|20)\d{2}\)?\s+\d+[–-]\d+/.test(seg))
        ) {
          break;
        }
        titleParts.push(seg);
        j++;
      }

      if (titleParts.length === 0) return null;
      const rawTitle = titleParts.join(", ");
      const remainder = parts.slice(j).join(", ");
      const cleaned = rawTitle.replace(/^[„"“\s]+|[”"\s.;:]+$/g, "").trim();
      return { title: cleaned || null, rawTitle, remainder, isShortCitation: false };
    },

    findTitleEnd(str) {
      const punctRe = /[.?!](?=\s|$)/g;
      let m;
      while ((m = punctRe.exec(str)) !== null) {
        if (m[0] !== ".") return m.index + 1;
        const prefix = str.slice(0, m.index + 1);
        const restAfter = str.slice(m.index + 1);
        if (this.TITLE_ABBREV_DOT_RE.test(prefix)) continue;
        // Gattungsabkürzungen im Titel überspringen (z. B. "E. coli", "S. aureus", "H. pylori")
        if (/\b[A-Z]\.$/.test(prefix) && /^\s+[a-z]{3,}\b/.test(restAfter)) continue;
        return m.index + 1;
      }
      return -1;
    },

    extractTitle(rest, hasId = false) {
      const ieeeParsed = this.extractIeeeStyleTitle(rest);
      if (ieeeParsed && ieeeParsed.title) {
        return ieeeParsed;
      }

      let tail = "";
      const apaMatch = rest.match(this.APA_YEAR_RE);
      const beforeApa = apaMatch ? rest.slice(0, apaMatch.index) : "";
      if (
        apaMatch &&
        apaMatch.index < rest.length * 0.7 &&
        !/(?:https?:\/\/|\bdoi:\s*|\b10\.\d{4,9}\/)/i.test(beforeApa)
      ) {
        tail = rest.slice(apaMatch.index + apaMatch[0].length);
      } else {
        const etAlMatch = rest.match(/\b(?:et\s+al\.|u\.\s*a\.)[;,]?\s+/i);
        const consortiumColonMatch = !etAlMatch ? rest.match(this.CONSORTIUM_COLON_RE) : null;
        if (etAlMatch) {
          tail = rest.slice(etAlMatch.index + etAlMatch[0].length);
          const groupMatch = tail.match(this.POST_ET_AL_GROUP_RE);
          if (groupMatch) {
            const afterGroup = tail.slice(groupMatch[0].length);
            const nextEnd = this.findTitleEnd(afterGroup);
            const nextSentence = nextEnd > 0 ? afterGroup.slice(0, nextEnd) : afterGroup;
            if (
              nextSentence.trim().split(/\s+/).length >= 4 &&
              !/\b(?:19|20)\d{2}\s*[;,:]/i.test(nextSentence)
            ) {
              tail = afterGroup;
            }
          }
        } else if (consortiumColonMatch) {
          tail = rest.slice(consortiumColonMatch[0].length);
        } else {
          const dotMatch = rest.match(/\.\s+(?![A-ZÄÖÜ]\.(?:\s|,|$))/);
          if (!dotMatch) {
            return { title: null, rawTitle: "", remainder: rest, isShortCitation: false };
          }
          tail = rest.slice(dotMatch.index + dotMatch[0].length);
        }
      }

      if (hasId) {
        const beforeUrlOrDoi = tail
          .replace(/(?:https?:\/\/\S+|\bdoi:\s*\S+|\b10\.\d{4,9}\/\S+)[\s\S]*$/i, "")
          .replace(/\(\s*(?:19|20)\d{2}[a-z]?\s*\)\.?\s*$/, "")
          .trim();
        if (this.isShortCitationSegment(beforeUrlOrDoi, true)) {
          return { title: null, rawTitle: "", remainder: tail, isShortCitation: true };
        }
      }

      const shortCiteMatch = tail.trim().match(this.SHORT_CITE_VOL_PAGE_RE);
      if (shortCiteMatch && this.isShortCitationSegment(tail.trim(), false)) {
        return {
          title: null,
          rawTitle: "",
          remainder: tail,
          isShortCitation: true,
          volume: shortCiteMatch[2],
          firstPage: shortCiteMatch[3],
        };
      }

      const quoteMatch = tail.match(/^[„"“]([^"”„“]{8,})[”"](?:\.|,|\s|$)/);
      let rawTitle = "";
      let remainder = "";
      if (quoteMatch) {
        rawTitle = quoteMatch[1];
        remainder = tail.slice(quoteMatch[0].length);
      } else {
        const tailBeforeUrl = tail.replace(/\s+https?:\/\/\S+[\s\S]*$/i, "");
        const endIdx = this.findTitleEnd(tailBeforeUrl);
        rawTitle = endIdx > 0 ? tailBeforeUrl.slice(0, endIdx) : tailBeforeUrl;
        remainder = endIdx > 0 ? tail.slice(rawTitle.length) : tail.slice(tailBeforeUrl.length);
      }

      const cleaned = rawTitle
        .replace(/\[[^\]]*\]/g, "")
        .replace(/:\s*arXiv\b.*$/i, "")
        .replace(/^[ .;:"„“]+|[ .;:"”]+$/g, "")
        .replace(/;\s*(?:19|20)\d{2}\s*$/, "")
        .trim();

      return { title: cleaned || null, rawTitle, remainder, isShortCitation: false };
    },

    extractYear(rest, remainder, rawTitle) {
      const apaYear = stripNonPublicationYearTokens(rest).match(this.APA_YEAR_RE);
      if (apaYear && apaYear.index < rest.length * 0.7) {
        return parseInt(apaYear[1], 10);
      }

      const cleanRem = stripNonPublicationYearTokens(remainder);
      const semiYear = cleanRem.match(
        /\b((?:19|20)\d{2})(?:\s+(?:[A-ZÄÖÜa-zäöüß]{3,10}\.?(?:\s+\d{1,2})?))?\s*;/
      );
      if (semiYear) return parseInt(semiYear[1], 10);

      const remParen = cleanRem.match(/\([^)]*\b((?:19|20)\d{2})[a-z]?\b[^)]*\)/);
      if (remParen) return parseInt(remParen[1], 10);

      const remMatch = cleanRem.match(this.YEAR_RE);
      if (remMatch) return parseInt(remMatch[1], 10);

      for (const segment of [stripNonPublicationYearTokens(rawTitle), stripNonPublicationYearTokens(rest)]) {
        const m = segment.match(this.YEAR_RE);
        if (m) return parseInt(m[1], 10);
      }
      return null;
    },

    extractFirstAuthor(rest) {
      const trimmed = rest.replace(/^\*+\s*/, "").trim();
      if (!trimmed) return null;

      const firstCommaChunk = trimmed.split(/[,;]/)[0].trim();
      if (/^[A-Z]\.(?:[\s-]*[A-Z]\.)*\s+et\s+al\.?$/i.test(firstCommaChunk)) {
        return null;
      }
      const ieeeAuthorMatch = firstCommaChunk.match(/^(?:[A-ZÄÖÜ]\.(?:\s*-?\s*[A-ZÄÖÜ]\.)*)\s+(.+)$/);
      if (ieeeAuthorMatch) {
        const cleanedIeee = ieeeAuthorMatch[1]
          .replace(/\s+et\s+al\.?$/i, "")
          .replace(/\s+(?:Jr\.?|Sr\.?|II|III|IV|2nd|3rd)$/i, "")
          .trim();
        const surnameWords = cleanedIeee.split(/\s+/);
        const surname = surnameWords[surnameWords.length - 1].replace(/[.,;:]+$/, "");
        return surname.length >= 2 ? surname : null;
      }

      const authorSegment = trimmed
        .split(/\b(?:et\s+al\.|u\.\s*a\.)/i)[0]
        .split(/\.\s+(?![A-ZÄÖÜ]\.(?:\s|,|$))/)[0]
        .trim();
      if (!authorSegment) return null;

      const firstChunk = /[,;]/.test(authorSegment)
        ? authorSegment.split(/[,;]/)[0].trim()
        : authorSegment;

      const withoutInitials = firstChunk
        .replace(/\s+(?:[A-ZÄÖÜ]\.?(?:\s+[A-ZÄÖÜ]\.?)*|[A-ZÄÖÜ]{1,4}(?:-[A-ZÄÖÜ]{1,3})?)$/, "")
        .replace(/\s+(?:Jr\.?|Sr\.?|II|III|IV|2nd|3rd)$/i, "")
        .trim();
      if (withoutInitials) {
        const words = withoutInitials.split(/\s+/);
        return words[words.length - 1].replace(/[.,;:]+$/, "");
      }
      const firstToken = firstChunk.match(/^([^\s,;.]+)/);
      return firstToken ? firstToken[1].replace(/[.,;:]+$/, "") : null;
    },

    joinContinuation(prevText, nextLine) {
      if (!prevText) return nextLine;
      if (prevText.endsWith("/")) return prevText + nextLine;
      if (/https?:\/\/\S+[-%]$|10\.\d{4,9}\/\S+-$/.test(prevText)) return prevText + nextLine;
      if (/\d[–—-]$/.test(prevText) && /^\d/.test(nextLine)) return prevText + nextLine;
      if (/10\.\d{4,9}\/[A-Za-z0-9.\-]+$/.test(prevText) && /^\(\d{2}\)[0-9A-Za-z][0-9A-Za-z\-]+/.test(nextLine)) {
        return prevText + nextLine;
      }
      if (/(?:https?:\/\/\S+\.|10\.\d{4,9}\/\S+\.)$/.test(prevText) && /^[a-z0-9_]/i.test(nextLine)) {
        return prevText + nextLine;
      }
      // Springer/Wiley/MDPI brechen DOIs oft ohne Bindestrich mitten im Wort oder in der Zahl um
      if (
        /(?:https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\/\S*[^\s.]|\b10\.\d{4,9}\/\S*[^\s.])$/i.test(prevText) &&
        /^[A-Za-z0-9._\-/]+\.?$/.test(nextLine) &&
        !/^(?:19|20)\d{2}\.?$/.test(nextLine)
      ) {
        return prevText + nextLine;
      }

      const hyphenEnd = prevText.match(/([A-Za-zÄÖÜäöüß]+)\s*-$/);
      if (hyphenEnd && /^[A-Za-zÄÖÜäöüß]/.test(nextLine)) {
        const leftWord = hyphenEnd[1];
        const stem = prevText.slice(0, prevText.length - hyphenEnd[0].length) + leftWord;
        const rightStartsLower = /^[a-zäöüß]/.test(nextLine);
        const bothAllCaps =
          leftWord.length >= 2 && leftWord === leftWord.toUpperCase() && /^[A-ZÄÖÜ]{2,}/.test(nextLine);
        if (bothAllCaps) return stem + nextLine;
        if (rightStartsLower) {
          return this.COMPOUND_HYPHEN_PREFIXES.has(leftWord.toLowerCase())
            ? `${stem}-${nextLine}`
            : stem + nextLine;
        }
        return `${stem}-${nextLine}`;
      }
      return `${prevText} ${nextLine}`;
    },

    extractLancetBlock(blockLines) {
      if (!blockLines || blockLines.length < 3) return null;
      const [authorLine, titleLine, ...restLines] = blockLines;
      const restJoined = restLines.join(" ").trim();
      const hasBulletSep = /[∙·•]/.test(authorLine);
      const looksLikeLancetAuthors =
        hasBulletSep ||
        /^[A-ZÄÖÜ][A-Za-zÄÖÜäöüß'\-]+,\s+[A-Z]{1,4}$/.test(authorLine) ||
        (!/[.;]/.test(authorLine) &&
          authorLine.length <= 70 &&
          /^(?:https?:\/\/|.{2,50}\.\s*(?:19|20)\d{2}\b|.+,\s*(?:19|20)\d{2}\b)/i.test(restJoined));

      if (!looksLikeLancetAuthors || !titleLine || titleLine.length < 10) return null;
      if (!/(?:(?:19|20)\d{2}|https?:\/\/)/i.test(restJoined)) return null;

      return {
        title: titleLine.replace(/[ .;]+$/, "").trim(),
        rawTitle: titleLine,
        remainder: restJoined,
        firstAuthor: this.extractFirstAuthor(authorLine),
      };
    },

    normalizeInput(rawText) {
      return rawText
        .replace(/[\uFEFF\u200B\u200C\u200D\u00AD]/g, "")
        .replace(/\u00A0/g, " ")
        .replace(/[\u2010\u2011]/g, "-")
        .replace(/<\/?(?:scp|italic|bold|sub|sup|ar\s*ticle-title\b[^>]*)>/gi, "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
    },

    appendToLastBlock(blocks, line) {
      if (blocks.length === 0) return;
      const last = blocks[blocks.length - 1];
      last.text = this.joinContinuation(last.text, line);
      last.lines.push(line);
    },

    detectNumberingMode(cleanLines) {
      let hasStandardAny = false;
      let standardSeqCount = 0;
      let lastStandardNum = 0;
      let bareSeqCount = 0;
      let lastBareNum = 0;

      for (const rawLine of cleanLines) {
        const line = rawLine.trim();
        if (!line || this.STOP_SECTION_RE.test(line)) continue;

        const mStd = line.match(this.NUMBERED_LINE_RE) || line.match(this.STANDALONE_NUM_RE);
        if (mStd) {
          hasStandardAny = true;
          const num = parseInt(mStd[1] || mStd[2] || mStd[3], 10);
          if (lastStandardNum === 0) {
            if (num >= 1 && num <= 5) {
              lastStandardNum = num;
              standardSeqCount = 1;
            }
          } else if (num > lastStandardNum && num <= lastStandardNum + 3) {
            lastStandardNum = num;
            standardSeqCount++;
          }
          continue;
        }

        const mBare = line.match(this.BARE_NUMBERED_LINE_RE);
        if (mBare) {
          const num = parseInt(mBare[1], 10);
          if (lastBareNum === 0) {
            if (num >= 1 && num <= 5) {
              lastBareNum = num;
              bareSeqCount = 1;
            }
          } else if (num > lastBareNum && num <= lastBareNum + 3) {
            lastBareNum = num;
            bareSeqCount++;
          }
        }
      }

      if (bareSeqCount >= 3 && bareSeqCount > standardSeqCount) {
        return "bare";
      }
      return hasStandardAny ? "standard" : "none";
    },

    parseNumberedLines(lines, { mode = "standard" } = {}) {
      const rawBlocks = [];
      let lockedStyle = mode === "bare" ? "bare" : null;
      let skipNextRunningTitle = false;
      let inSkippedRegion = false;

      const hasFollowingSequentialRef = (startIdx, expectedMinNum) => {
        for (let k = startIdx; k < lines.length; k++) {
          const probe = lines[k].trim();
          if (!probe) continue;
          if (lockedStyle === "bare") {
            const bm = probe.match(this.BARE_NUMBERED_LINE_RE);
            if (!bm) continue;
            const bNum = parseInt(bm[1], 10);
            if (bNum >= expectedMinNum && bNum <= expectedMinNum + 3) return true;
            continue;
          }
          const pm = probe.match(this.NUMBERED_LINE_RE) || probe.match(this.STANDALONE_NUM_RE);
          if (!pm) continue;
          const pStyle = pm[1] ? "bracket" : pm[2] ? "dot" : "paren";
          if (lockedStyle && pStyle !== lockedStyle) continue;
          const pNum = parseInt(pm[1] || pm[2] || pm[3], 10);
          if (pNum >= expectedMinNum && pNum <= expectedMinNum + 3) {
            return true;
          }
        }
        return false;
      };

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;

        const isWrappedNumericIdTail =
          !inSkippedRegion &&
          rawBlocks.length > 0 &&
          /^\d{1,4}$/.test(line) &&
          /(?:https?:\/\/\S+|10\.\d{4,9}\/\S+)[-/.]$/i.test(rawBlocks[rawBlocks.length - 1].text);

        if (!isWrappedNumericIdTail && (this.PAGE_HEADER_RE.test(line) || this.PORTAL_LINE_RE.test(line))) {
          if (/^n engl j med\s+\d+;\d+\s+nejm\.org\b/i.test(line)) {
            skipNextRunningTitle = true;
          }
          continue;
        }
        if (skipNextRunningTitle) {
          skipNextRunningTitle = false;
          if (
            !this.NUMBERED_LINE_RE.test(line) &&
            !this.STANDALONE_NUM_RE.test(line) &&
            !(lockedStyle === "bare" && this.BARE_NUMBERED_LINE_RE.test(line)) &&
            !/[.;:]/.test(line) &&
            line.length <= 90
          ) {
            continue;
          }
        }
        if (rawBlocks.length > 0 && this.STOP_SECTION_RE.test(line)) {
          const lastNum = rawBlocks[rawBlocks.length - 1].num;
          if (hasFollowingSequentialRef(i + 1, lastNum + 1)) {
            inSkippedRegion = true;
            continue;
          }
          break;
        }
        // Abbildungs-Panel-Labels (z. B. "a b c") zwischen zwei Referenzen überspringen
        if (
          !inSkippedRegion &&
          rawBlocks.length > 0 &&
          /^[a-h](?:\s+[a-h]){1,7}$/.test(line) &&
          /\(\s*(?:19|20)\d{2}[a-z]?\s*\)\.?\s*$/.test(rawBlocks[rawBlocks.length - 1].text) &&
          hasFollowingSequentialRef(i + 1, rawBlocks[rawBlocks.length - 1].num + 1)
        ) {
          inSkippedRegion = true;
          continue;
        }

        if (lockedStyle === "bare") {
          const mBare = line.match(this.BARE_NUMBERED_LINE_RE);
          if (mBare) {
            const num = parseInt(mBare[1], 10);
            const restText = mBare[2].trim();
            const prevBlock = rawBlocks.length > 0 ? rawBlocks[rawBlocks.length - 1] : null;
            const lastNum = prevBlock ? prevBlock.num : 0;

            if (inSkippedRegion) {
              if (num > lastNum && num <= lastNum + 5) {
                inSkippedRegion = false;
                rawBlocks.push({ num, text: restText, lines: restText ? [restText] : [] });
              }
              continue;
            }

            const isValidBareStart =
              (rawBlocks.length === 0 && num >= 1 && num <= 5) ||
              (rawBlocks.length > 0 && num > lastNum && num <= lastNum + 3);

            if (isValidBareStart) {
              rawBlocks.push({ num, text: restText, lines: restText ? [restText] : [] });
              continue;
            }
          }
          if (!inSkippedRegion) {
            this.appendToLastBlock(rawBlocks, line);
          }
          continue;
        }

        const mInline = line.match(this.NUMBERED_LINE_RE);
        const mStandalone = !mInline ? line.match(this.STANDALONE_NUM_RE) : null;
        if (mInline || mStandalone) {
          const m = mInline || mStandalone;
          const style = m[1] ? "bracket" : m[2] ? "dot" : "paren";
          if (lockedStyle && style !== lockedStyle) {
            if (!inSkippedRegion) this.appendToLastBlock(rawBlocks, line);
            continue;
          }

          const num = parseInt(m[1] || m[2] || m[3], 10);
          const restText = mInline ? mInline[4].trim() : "";
          const prevBlock = rawBlocks.length > 0 ? rawBlocks[rawBlocks.length - 1] : null;
          const lastNum = prevBlock ? prevBlock.num : 0;

          if (inSkippedRegion) {
            if (num > lastNum && num <= lastNum + 5) {
              inSkippedRegion = false;
              rawBlocks.push({ num, text: restText, lines: restText ? [restText] : [] });
            }
            continue;
          }

          const prevEndsWithRangeDash = prevBlock ? /[-–—]\s*$/.test(prevBlock.text) : false;
          const prevEndsWithDigitRangeDash = prevBlock ? /\d[-–—]\s*$/.test(prevBlock.text) : false;

          const isWrappedPageNumber =
            (Boolean(mStandalone && prevBlock) && (prevEndsWithRangeDash || num > lastNum + 5 || num <= lastNum)) ||
            (Boolean(prevBlock) && style === "dot" && prevEndsWithDigitRangeDash);
          const isWrappedYear = rawBlocks.length > 0 && num >= 1900 && num <= 2099 && num > lastNum + 10;
          const isWrappedVolume =
            rawBlocks.length > 0 &&
            num <= lastNum &&
            (/^(?:Epub|DOI:|https?:|Available|Verfügbar|p\.|pp\.|S\.)/i.test(restText) ||
              (rawBlocks.length >= 10 && num < lastNum - 5));

          if (isWrappedPageNumber || isWrappedYear || isWrappedVolume) {
            this.appendToLastBlock(rawBlocks, line);
            continue;
          }

          if (!lockedStyle) lockedStyle = style;
          rawBlocks.push({ num, text: restText, lines: restText ? [restText] : [] });
        } else if (!inSkippedRegion) {
          this.appendToLastBlock(rawBlocks, line);
        }
      }
      return rawBlocks;
    },

    parseUnnumberedLines(normalized, lines, cleanLines) {
      const paragraphs = normalized
        .trim()
        .split(/\n\s*\n+/)
        .map((p) =>
          p
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l && !this.PAGE_HEADER_RE.test(l) && !this.STOP_SECTION_RE.test(l))
            .reduce((acc, l) => (acc ? this.joinContinuation(acc, l) : l), "")
        )
        .filter(Boolean);

      if (paragraphs.length > 1) {
        return paragraphs.map((text, idx) => ({ num: idx + 1, text }));
      }

      const apaStartCount = cleanLines.filter((l) => this.APA_ENTRY_START_RE.test(l.trim())).length;
      const apaYearCount = cleanLines.filter((l) => this.APA_YEAR_RE.test(l.trim())).length;

      if (apaStartCount >= 2 && apaYearCount >= 2) {
        const rawBlocks = [];
        let current = "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || this.PAGE_HEADER_RE.test(line) || this.PORTAL_LINE_RE.test(line)) continue;
          if (rawBlocks.length > 0 && this.STOP_SECTION_RE.test(line)) break;

          const prevLooksComplete =
            Boolean(current) &&
            this.APA_YEAR_RE.test(current) &&
            !/(?:,|&|\bIn|\(Eds?\.\),|-)$/.test(current.trim());

          if (!current) {
            if (this.APA_ENTRY_START_RE.test(line)) current = line;
          } else if (prevLooksComplete && this.APA_ENTRY_START_RE.test(line)) {
            rawBlocks.push({ num: rawBlocks.length + 1, text: current });
            current = line;
          } else {
            current = this.joinContinuation(current, line);
          }
        }
        if (current) rawBlocks.push({ num: rawBlocks.length + 1, text: current });
        return rawBlocks;
      }

      return cleanLines
        .map((l) => l.trim())
        .filter((l) => l && !this.STOP_SECTION_RE.test(l))
        .map((text, idx) => ({ num: idx + 1, text }));
    },

    resolveS2Id({ doi, arxivId, pmcId, pmid }) {
      if (arxivId && (!doi || /^10\.48550\/arxiv\./i.test(doi))) return `ARXIV:${arxivId}`;
      if (doi) return `DOI:${doi}`;
      if (arxivId) return `ARXIV:${arxivId}`;
      if (pmcId) return `PMCID:${pmcId}`;
      if (pmid) return `PMID:${pmid}`;
      return null;
    },

    parseEntryBlock({ num, text: rawJoined, lines: blockLines }) {
      const text = this.repairWrappedIds(rawJoined);
      const doiMatch = text.match(this.DOI_RE);
      const arxivMatch = text.match(this.ARXIV_RE);
      const pmcMatch = text.match(this.PMC_RE);
      const pmidMatch = text.match(this.PMID_RE);
      const nctMatch = text.match(this.NCT_RE);
      const urlMatch = text.match(this.URL_RE);

      const doi = doiMatch ? this.cleanDoi(doiMatch[1]) : null;
      const arxivId = arxivMatch ? arxivMatch[1] : null;
      const pmcId = pmcMatch ? pmcMatch[1].toUpperCase() : null;
      const pmid = pmidMatch ? pmidMatch[1] : null;
      const nctId = nctMatch ? nctMatch[1].toUpperCase() : null;
      const url = urlMatch ? this.cleanUrl(urlMatch[1]) : null;
      const s2Id = this.resolveS2Id({ doi, arxivId, pmcId, pmid });

      const lancet = this.extractLancetBlock(blockLines);
      const extracted = lancet
        ? { ...lancet, isShortCitation: false }
        : this.extractTitle(text, Boolean(doi || arxivId));
      let { title, rawTitle, remainder, isShortCitation, volume = null, firstPage = null } = extracted;
      if (!volume || !firstPage) {
        const vanVolPage = text.match(
          /\b(?:19|20)\d{2}(?:\s+[A-Za-z]{3,9}\.?(?:\s+\d{1,2})?)?\s*;\s*(\d{1,5})(?:\s*\([^)]*\))?\s*:\s*([a-z]*\d+)/i
        );
        if (vanVolPage) {
          volume = vanVolPage[1];
          firstPage = vanVolPage[2];
        }
      }

      return {
        num,
        raw: text,
        doi,
        arxivId,
        pmcId,
        pmid,
        nctId,
        url,
        s2Id,
        title,
        isShortCitation,
        volume,
        firstPage,
        year: this.extractYear(text, remainder, rawTitle),
        firstAuthor: lancet ? lancet.firstAuthor : this.extractFirstAuthor(text),
      };
    },

    parse(rawText) {
      if (!rawText || !rawText.trim()) return [];
      const normalized = this.normalizeInput(rawText);
      const lines = normalized.split("\n");
      const cleanLines = lines.filter((l) => {
        const t = l.trim();
        return t && !this.PAGE_HEADER_RE.test(t) && !this.PORTAL_LINE_RE.test(t);
      });

      const numberingMode = this.detectNumberingMode(cleanLines);

      const rawBlocks =
        numberingMode !== "none"
          ? this.parseNumberedLines(lines, { mode: numberingMode })
          : this.parseUnnumberedLines(normalized, lines, cleanLines);

      return rawBlocks.map((block) => this.parseEntryBlock(block));
    },
  };

  global.LitChecker = Object.assign(global.LitChecker || {}, { ReferenceParser });
})(typeof window !== "undefined" ? window : globalThis);
