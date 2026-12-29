/**
 * Regenerates the committed jurisdiction export and the table in the coverage document.
 * Usage: npx tsx packages/upstream-adapter/src/jurisdictions/generate.ts <upstream directory> [YYYY-MM-DD]
 * See docs/research/jurisdiction-coverage.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderMatrix, replaceGeneratedPart } from './matrix.js';
import { runProbe } from './run-probe.js';

const [upstreamDirectory, asOf = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
if (upstreamDirectory === undefined) {
  throw new Error('Name the directory that holds the unpacked upstream package');
}

const exportFile = new URL('./jurisdictions.generated.json', import.meta.url);
const documentFile = new URL('../../../../docs/research/jurisdiction-coverage.md', import.meta.url);

const result = await runProbe(resolve(upstreamDirectory), asOf);
writeFileSync(exportFile, `${JSON.stringify(result.export, null, 2)}\n`);
writeFileSync(
  documentFile,
  replaceGeneratedPart(readFileSync(documentFile, 'utf8'), renderMatrix(result.export)),
);
console.log(
  `Wrote ${String(result.export.places.length)} places for upstream ${result.export.upstreamVersion}. Refused connections to: ${result.blockedHosts.join(', ') || 'none'}.`,
);
