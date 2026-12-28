/** Source of new random identifiers (UUIDs). Person folder names come only from here. */
export interface IdGenerator {
  newId(): string;
}
