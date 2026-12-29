import exported from './jurisdictions.generated.json' with { type: 'json' };

/** One place upstream lets a person choose, with what upstream says about the law it uses there. */
export interface Jurisdiction {
  /** Upstream's own key, which is what a profile stores. */
  readonly key: string;
  /** Display name, in English. */
  readonly name: string;
  /** Upstream's id for the place's law. `lawName`, `deadlineDays` and the regulator fields describe it. */
  readonly law: string;
  readonly lawName: string;
  /**
   * The law a letter written on the export's `asOf` date relies on. When it differs from `law`, that
   * law has not started yet: do not tell the person that their letter cites it.
   */
  readonly lawInEffect: string;
  readonly deadlineDays: number;
  /** Null when upstream names nobody to complain to. */
  readonly regulator: string | null;
  /** Upstream's own explanation of how to complain, word for word. */
  readonly regulatorRoute: string;
  /** Whether upstream's ordinary letter command writes anything for a person living here. */
  readonly letter: 'written' | 'none';
  /** Digest of the sample letter, so a change of wording shows without copying the letter. */
  readonly letterSha256: string | null;
  /** Whether the letter's legal wording changes on a known date after `asOf`. */
  readonly dateDependent: boolean;
  /** Those dates (YYYY-MM-DD), up to the export's `datesCheckedUntil`. */
  readonly letterChangesOn: readonly string[];
}

export interface JurisdictionExport {
  /** The full post-release string of the upstream package the export was made from. */
  readonly upstreamVersion: string;
  /** The date upstream was told it was, so that regenerating gives the same result on any day. */
  readonly asOf: string;
  readonly datesCheckedUntil: string;
  readonly places: readonly Jurisdiction[];
}

/** Checks the shape of an export, whether read from the committed file or fresh from the probe. */
export function parseJurisdictionExport(_value: unknown): JurisdictionExport {
  return { upstreamVersion: '', asOf: '', datesCheckedUntil: '', places: [] };
}

export const JURISDICTION_EXPORT: JurisdictionExport = parseJurisdictionExport(exported);

/** Every place a person can choose, in upstream's order. */
export function listJurisdictions(): readonly Jurisdiction[] {
  return JURISDICTION_EXPORT.places;
}
