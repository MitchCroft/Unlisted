/**
 * What a link does when it is used, in the same step that uses it up. Nothing uses one yet, so there is none.
 * Each part that brings a use adds what it changes here, and why that can be refused. `packages/db/src/links`
 * does not compile until both databases know how to make the change.
 */
export type LinkChange = never;
/** Why a change could not be made, for example because somebody has the address by now. */
export type LinkRefusal = never;

/** For whoever has to make a change. It does not compile any more once there is one. */
export function neverChanged(_change: never): never {
  throw new Error('No link changes anything yet');
}
