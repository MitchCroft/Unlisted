import type { PersonId, StoredMailConnection } from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type Row = typeof schema.mailConnection.$inferSelect;

export function toRow(connection: StoredMailConnection): Row {
  const { id, personId, kind, preset, settings, lastTest, sealedSecret } = connection;
  return {
    id,
    personId,
    kind,
    preset: preset ?? null,
    settings,
    encryptedSecret: sealedSecret ?? null,
    lastTestAt: lastTest?.at ?? null,
    lastTestResult: lastTest?.result ?? null,
  };
}

export function fromRow(row: Row, personId: PersonId): StoredMailConnection {
  const { lastTestAt: at, lastTestResult: result } = row;
  return {
    id: row.id,
    personId,
    kind: row.kind,
    preset: row.preset ?? undefined,
    settings: row.settings,
    sealedSecret: row.encryptedSecret ?? undefined,
    lastTest: at === null || result === null ? undefined : { at, result },
  };
}
