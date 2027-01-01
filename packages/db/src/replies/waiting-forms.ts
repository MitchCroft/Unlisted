import { asRequestRef } from '@unlisted/core';
import type {
  ListedForm,
  PersonId,
  RequestRef,
  WaitingForm,
  WaitingFormRepository,
} from '@unlisted/core';
import { and, eq, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { fromJson } from '../notifications/stored-json.js';
import type { PostgresDatabase } from '../postgres.js';
import { inPortions } from '../requests/request-row.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

const rowsOf = (personId: PersonId, forms: readonly ListedForm[]) =>
  forms.map(({ fingerprint, form }) => ({
    ...{ personId, requestRef: form.ref, fingerprint, form },
  }));

export class SqliteWaitingFormRepository implements WaitingFormRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  save(personId: PersonId, forms: readonly ListedForm[]): Promise<boolean> {
    const { person, waitingForm } = sqliteSchema;
    // At once in this process, and no other one writes in between.
    return Promise.resolve().then(() =>
      this.db.transaction(
        (tx) => {
          const its = eq(person.id, personId);
          if (tx.select({ id: person.id }).from(person).where(its).get() === undefined) {
            return false;
          }
          tx.delete(waitingForm).where(eq(waitingForm.personId, personId)).run();
          for (const rows of inPortions(rowsOf(personId, forms))) {
            tx.insert(waitingForm).values(rows).run();
          }
          return true;
        },
        { behavior: 'immediate' },
      ),
    );
  }

  async find(personId: PersonId, ref: RequestRef): Promise<ListedForm | undefined> {
    const { waitingForm: its } = sqliteSchema;
    const [row] = await this.db
      .select({
        fingerprint: sql<unknown>`${its.fingerprint}`,
        form: sql<unknown>`${its.form}`,
      })
      .from(its)
      .where(and(eq(its.personId, personId), eq(its.requestRef, ref)));
    return row && toListed(ref, row.fingerprint, fromJson(row.form));
  }
}

export class PostgresWaitingFormRepository implements WaitingFormRepository {
  constructor(private readonly db: PostgresDatabase) {}

  save(personId: PersonId, forms: readonly ListedForm[]): Promise<boolean> {
    const { person, waitingForm } = postgresSchema;
    return this.db.transaction(
      async (tx) => {
        // The person stays until the end.
        const its = eq(person.id, personId);
        const people = await tx
          .select({ id: person.id })
          .from(person)
          .where(its)
          .for('no key update');
        if (people.length === 0) return false;
        await tx.delete(waitingForm).where(eq(waitingForm.personId, personId));
        for (const rows of inPortions(rowsOf(personId, forms))) {
          await tx.insert(waitingForm).values(rows);
        }
        return true;
      },
      { isolationLevel: 'read committed' },
    );
  }

  async find(personId: PersonId, ref: RequestRef): Promise<ListedForm | undefined> {
    const { waitingForm: its } = postgresSchema;
    const [row] = await this.db
      .select({ fingerprint: its.fingerprint, form: its.form })
      .from(its)
      .where(and(eq(its.personId, personId), eq(its.requestRef, ref)));
    return row && toListed(ref, row.fingerprint, row.form);
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Somebody types their details into this page, so nothing is shown of a form that is damaged. */
function toListed(ref: RequestRef, fingerprint: unknown, form: unknown): ListedForm | undefined {
  if (!isText(fingerprint) || !isObject(form)) return undefined;
  const { asksFor, brokerName, enter, instructions, page } = form;
  const isWhole =
    form['ref'] === ref &&
    isText(brokerName) &&
    isText(page) &&
    /^(?:https:\/\/|$)/i.test(page) &&
    isObject(enter) &&
    Object.values(enter).every(isText) &&
    [asksFor, instructions].every((text) => text === undefined || isText(text));
  if (!isWhole) return undefined;
  const whole: WaitingForm = {
    ...{ ref: asRequestRef(ref), brokerName, page, enter: enter as WaitingForm['enter'] },
    ...(isText(asksFor) ? { asksFor } : {}),
    ...(isText(instructions) ? { instructions } : {}),
  };
  return { form: whole, fingerprint };
}
