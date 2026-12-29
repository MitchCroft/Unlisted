import { parseJurisdictionExport, type Jurisdiction } from './export-format.js';
import exported from './jurisdictions.generated.json' with { type: 'json' };

export type { Jurisdiction, JurisdictionExport } from './export-format.js';

/** What the pinned upstream version supports. Made by generate.ts: never edit the JSON by hand. */
export const JURISDICTION_EXPORT = parseJurisdictionExport(exported);

/** Every place a person can choose, in upstream's order. */
export function listJurisdictions(): readonly Jurisdiction[] {
  return JURISDICTION_EXPORT.places;
}
