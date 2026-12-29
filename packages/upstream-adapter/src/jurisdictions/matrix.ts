import type { Jurisdiction, JurisdictionExport } from './export-format.js';

export interface KeyDifference {
  /** Upstream has the key, the export has no row for it. */
  readonly missing: readonly string[];
  /** The export has a row for a key upstream no longer has. */
  readonly removed: readonly string[];
}

/** Compares the export's rows with the keys upstream really has. */
export function compareKeys(
  exported: JurisdictionExport,
  upstreamKeys: readonly string[],
): KeyDifference {
  const rows = exported.places.map((row) => row.key);
  return {
    missing: upstreamKeys.filter((key) => !rows.includes(key)),
    removed: rows.filter((key) => !upstreamKeys.includes(key)),
  };
}

const HEADINGS = [
  'Place',
  'Key',
  'Country',
  'Law the request is named after',
  'Days',
  'Regulator',
  'Letter',
  'Local brokers',
];

/** Renders the generated part of docs/research/jurisdiction-coverage.md, laid out as Prettier does. */
export function renderMatrix(exported: JurisdictionExport): string {
  const { upstreamVersion, asOf, datesCheckedUntil, places } = exported;
  const laws = new Set(places.map((row) => row.law)).size;
  return [
    '',
    `Upstream \`${upstreamVersion}\`: ${String(places.length)} places, ${String(laws)} laws. Letters are as written on ${asOf}; changes of wording were looked for up to ${datesCheckedUntil}.`,
    '',
    ...renderTable([HEADINGS, ...places.map((row) => renderRow(row, exported))]),
    '',
    '',
  ].join('\n');
}

function renderRow(row: Jurisdiction, exported: JurisdictionExport): readonly string[] {
  return [
    row.name,
    `\`${row.key}\``,
    describeCountries(row, exported),
    row.lawName,
    String(row.deadlineDays),
    row.regulator ?? 'None named',
    describeLetter(row),
    describeLocalBrokers(row),
  ].map((cell) => cell.replaceAll('|', '\\|'));
}

function describeCountries({ countries }: Jurisdiction, exported: JurisdictionExport): string {
  if (countries === 'any') return 'Any';
  if (countries.length > 1) return `${String(countries.length)} countries`;
  return exported.countries.find((country) => country.code === countries[0])?.name ?? '';
}

function describeLocalBrokers({ localBrokers }: Jurisdiction): string {
  const counts = [
    [localBrokers.email, 'by email'],
    [localBrokers.form, 'by form'],
    [localBrokers.workContacts, 'work-contact'],
  ] as const;
  const some = counts.filter(([count]) => count > 0);
  return some.map(([count, what]) => `${String(count)} ${what}`).join(', ') || 'None';
}

function describeLetter(row: Jurisdiction): string {
  if (row.letter === 'none') return 'None';
  const notes = [
    ...(row.lawInEffect === row.law ? [] : [`relies on \`${row.lawInEffect}\` for now`]),
    ...row.letterChangesOn.map((date) => `wording changes on ${date}`),
  ];
  return ['Written', ...notes].join('; ');
}

function renderTable(rows: readonly (readonly string[])[]): readonly string[] {
  const widths = HEADINGS.map((_heading, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const [headings, ...body] = rows.map(
    (row) => `| ${row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(' | ')} |`,
  );
  const rule = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
  return [headings ?? '', rule, ...body];
}

const START = '<!-- generated:start -->\n';
const END = '<!-- generated:end -->';

/** The text between the document's markers. */
export function generatedPart(document: string): string {
  const [from, to] = findGeneratedPart(document);
  return document.slice(from, to);
}

/** The document with the text between its markers replaced. */
export function replaceGeneratedPart(document: string, generated: string): string {
  const [from, to] = findGeneratedPart(document);
  return document.slice(0, from) + generated + document.slice(to);
}

function findGeneratedPart(document: string): readonly [from: number, to: number] {
  const start = document.indexOf(START);
  const end = document.indexOf(END);
  if (start === -1 || end < start) {
    throw new Error('The document needs generated:start and generated:end markers, in that order');
  }
  return [start + START.length, end];
}
