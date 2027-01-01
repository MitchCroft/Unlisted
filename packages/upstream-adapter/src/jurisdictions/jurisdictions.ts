import { parseJurisdictionExport, type Jurisdiction } from './export-format.js';
import exported from './jurisdictions.generated.json' with { type: 'json' };

export type { Jurisdiction, JurisdictionExport } from './export-format.js';

/** What the pinned upstream version supports. Made by generate.ts: never edit the JSON by hand. */
export const JURISDICTION_EXPORT = parseJurisdictionExport(exported);

const KEYS: ReadonlySet<unknown> = new Set(JURISDICTION_EXPORT.places.map(({ key }) => key));

/** Whether the pinned upstream version has this place. */
export const isKnownPlace = (place: unknown): boolean => KEYS.has(place);

const LAWS: ReadonlySet<unknown> = new Set(
  JURISDICTION_EXPORT.places.flatMap(({ law, lawInEffect }) => [law, lawInEffect]),
);

/** Whether the pinned upstream version has this law. It has none that no place uses. */
export const isKnownLaw = (law: unknown): boolean => LAWS.has(law);

/** Every place a person can choose, in upstream's order. */
export function listJurisdictions(): readonly Jurisdiction[] {
  return JURISDICTION_EXPORT.places;
}
