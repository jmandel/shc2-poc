/**
 * pack-pieces.ts — plain-language names for the kinds of piece a Pack manifest lists.
 *
 * The Packs page, each Pack's page and the Pack inspector all describe pieces with these.
 * No DOM and no Node imports: browser code imports this too.
 */

export type PieceKind = "schema" | "text_model" | "vocab" | "prior" | "table" | "view";

export const PIECE_KINDS: readonly { kind: PieceKind; name: string; does: string }[] = [
  {
    kind: "schema",
    name: "FHIR schema",
    does: "Resource types, element order and value sets of FHIR R4, so a card never spells out field names.",
  },
  {
    kind: "text_model",
    name: "Text model",
    does: "Which letters tend to follow which, counted over public FHIR and terminology text, so free text compresses well.",
  },
  {
    kind: "vocab",
    name: "Vocabulary",
    does: "A code system's codes in a fixed order, so a code travels as its position in the list.",
  },
  {
    kind: "prior",
    name: "Prior",
    does: "What this kind of record usually holds — which fields appear, typical values, how series step — so expected data costs few bits.",
  },
  {
    kind: "table",
    name: "Table",
    does: "Lookup tables, so a value that follows from another (a phenotype from a diplotype, a display from a code) is not sent.",
  },
  {
    kind: "view",
    name: "Profile rules",
    does: "What the Pack's FHIR profiles fix — profile URLs, ids, references, section scaffolding — so the decoder rebuilds it.",
  },
];

export const pieceKindName = (kind: string): string => PIECE_KINDS.find((k) => k.kind === kind)?.name ?? kind;
