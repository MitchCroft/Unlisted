/** Something stored cannot be read, because it is damaged. */
export const UNREADABLE_VALUE = 'UNREADABLE_VALUE';
/** Something cannot be turned into what is stored, so nothing was saved. */
export const UNWRITABLE_VALUE = 'UNWRITABLE_VALUE';

/** An error of the database, or about what is stored in it. It never holds a stored value. */
export abstract class DatabaseError extends Error {
  /**
   * The table and the column, for example `person.other_emails`, when one value is at fault. The log shows
   * it, so it comes from the app's own schema and never from the text or the fields of another error.
   */
  abstract readonly place: string | undefined;
}
