/** Looks up the name of a machine, in the way that a program on this system would. */
export interface NameLookup {
  /**
   * Every address of the name, as text and in the order in which to try them. None when there is no such
   * name. It rejects when nobody can tell, for example because no name server answers. It can take as long
   * as it likes: whoever asks sets the limit.
   */
  addressesOf(name: string): Promise<readonly string[]>;
}
