import type { CompanyCounts, Country, Region } from '@unlisted/core';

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
   * law has not started yet: do not tell the person that their letter cites it, or offer its
   * regulator. The reverse does not hold: a letter can still be worded around the broker's own policy
   * while the two are equal (India until its date in `letterChangesOn`).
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
  /** Codes of the countries upstream accepts with this place, or `any` for "anywhere else". */
  readonly countries: readonly string[] | 'any';
  readonly localBrokers: LocalBrokers;
  /** Letters and forms together, to brokers that upstream lists for every place too. */
  readonly companies: CompanyCounts;
}

/**
 * The brokers upstream lists for this place but not for every place. A broker on a US registry is
 * not among them, even for a US state, because upstream writes to it from everywhere. Nor are phone
 * companies, or brokers upstream holds back because it could not confirm that they cover the place.
 */
export interface LocalBrokers {
  readonly email: number;
  /** Those that take a request only through a form. */
  readonly form: number;
  /** Sellers of work contact details. Upstream writes to none of them until the person asks for it. */
  readonly workContacts: number;
}

export interface JurisdictionExport {
  /** The full post-release string of the upstream package the export was made from. */
  readonly upstreamVersion: string;
  /** The date upstream was told it was, so that regenerating gives the same result on any day. */
  readonly asOf: string;
  readonly datesCheckedUntil: string;
  readonly places: readonly Jurisdiction[];
  /** Every country upstream knows, with the other names it accepts as upstream compares them. */
  readonly countries: readonly Country[];
  /** The states and provinces from which upstream works out the place. */
  readonly regions: readonly Region[];
}

/** Checks the shape of an export, whether read from the committed file or fresh from the probe. */
export function parseJurisdictionExport(value: unknown): JurisdictionExport {
  const header = new Fields(value, 'export');
  return {
    upstreamVersion: header.text('upstreamVersion'),
    asOf: header.text('asOf'),
    datesCheckedUntil: header.text('datesCheckedUntil'),
    places: header.list('places').map((row, index) => {
      const fields = new Fields(row, `places[${String(index)}]`);
      return {
        key: fields.text('key'),
        name: fields.text('name'),
        law: fields.text('law'),
        lawName: fields.text('lawName'),
        lawInEffect: fields.text('lawInEffect'),
        deadlineDays: fields.number('deadlineDays'),
        regulator: fields.textOrNull('regulator'),
        regulatorRoute: fields.text('regulatorRoute'),
        letter: fields.letter('letter'),
        letterSha256: fields.textOrNull('letterSha256'),
        dateDependent: fields.flag('dateDependent'),
        letterChangesOn: fields.texts('letterChangesOn'),
        countries: fields.countries('countries'),
        localBrokers: parseLocalBrokers(fields.part('localBrokers')),
        companies: parseCompanies(fields.part('companies')),
      };
    }),
    countries: header.list('countries').map((row, index) => {
      const fields = new Fields(row, `countries[${String(index)}]`);
      return {
        code: fields.text('code'),
        name: fields.text('name'),
        otherNames: fields.texts('otherNames'),
      };
    }),
    regions: header.list('regions').map((row, index) => {
      const fields = new Fields(row, `regions[${String(index)}]`);
      return {
        country: fields.text('country'),
        code: fields.text('code'),
        name: fields.text('name'),
        place: fields.text('place'),
      };
    }),
  };
}

function parseLocalBrokers(fields: Fields): LocalBrokers {
  return {
    email: fields.count('email'),
    form: fields.count('form'),
    workContacts: fields.count('workContacts'),
  };
}

function parseCompanies(fields: Fields): CompanyCounts {
  return {
    peopleSearch: fields.count('peopleSearch'),
    all: fields.count('all'),
    allWithWorkContacts: fields.count('allWithWorkContacts'),
  };
}

/** Reads typed fields from untyped JSON, naming the field in the error when one is wrong. */
class Fields {
  private readonly fields: ReadonlyMap<string, unknown>;

  constructor(
    value: unknown,
    private readonly where: string,
  ) {
    if (typeof value !== 'object' || value === null) {
      throw new Error(`Jurisdiction export: ${where} is not an object`);
    }
    this.fields = new Map<string, unknown>(Object.entries(value));
  }

  text(name: string): string {
    const value = this.fields.get(name);
    return typeof value === 'string' ? value : this.refuse(name, 'text');
  }

  textOrNull(name: string): string | null {
    return this.fields.get(name) === null ? null : this.text(name);
  }

  number(name: string): number {
    const value = this.fields.get(name);
    return typeof value === 'number' ? value : this.refuse(name, 'a number');
  }

  count(name: string): number {
    const value = this.number(name);
    return Number.isInteger(value) && value >= 0 ? value : this.refuse(name, 'a whole number');
  }

  part(name: string): Fields {
    return new Fields(this.fields.get(name), `${this.where}.${name}`);
  }

  countries(name: string): readonly string[] | 'any' {
    if (this.fields.get(name) === 'any') return 'any';
    const codes = this.texts(name);
    return codes.length > 0 ? codes : this.refuse(name, 'any, or at least one country');
  }

  flag(name: string): boolean {
    const value = this.fields.get(name);
    return typeof value === 'boolean' ? value : this.refuse(name, 'true or false');
  }

  letter(name: string): 'written' | 'none' {
    const value = this.fields.get(name);
    return value === 'written' || value === 'none' ? value : this.refuse(name, 'written or none');
  }

  list(name: string): readonly unknown[] {
    const value = this.fields.get(name);
    return Array.isArray(value) ? value : this.refuse(name, 'a list');
  }

  texts(name: string): readonly string[] {
    return this.list(name).map((item) =>
      typeof item === 'string' ? item : this.refuse(name, 'a list of text'),
    );
  }

  private refuse(name: string, expected: string): never {
    throw new Error(`Jurisdiction export: ${this.where}.${name} should be ${expected}`);
  }
}
