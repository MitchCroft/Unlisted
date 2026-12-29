import type { JurisdictionExport } from './jurisdictions.js';

export interface KeyDifference {
  /** Upstream has the key, the export has no row for it. */
  readonly missing: readonly string[];
  /** The export has a row for a key upstream no longer has. */
  readonly removed: readonly string[];
}

/** Compares the export's rows with the keys upstream really has. */
export function compareKeys(
  _exported: JurisdictionExport,
  _upstreamKeys: readonly string[],
): KeyDifference {
  return { missing: [], removed: [] };
}

/** Renders the generated part of docs/research/jurisdiction-coverage.md. */
export function renderMatrix(_exported: JurisdictionExport): string {
  return '';
}

/** The text between the document's markers. */
export function generatedPart(_document: string): string {
  return '';
}

/** The document with the text between its markers replaced. */
export function replaceGeneratedPart(document: string, _generated: string): string {
  return document;
}
