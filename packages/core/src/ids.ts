/** Branded identifier types, so a PersonId can never be passed where an AccountId is expected. */
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type AccountId = Brand<string, 'AccountId'>;
export type PersonId = Brand<string, 'PersonId'>;
export type JobId = Brand<string, 'JobId'>;
export type EventId = Brand<string, 'EventId'>;
/** One press of "Send", with what was approved and what came of it. */
export type SendId = Brand<string, 'SendId'>;
/** Upstream's own reference for one request, for example `req-549c0580`. */
export type RequestRef = Brand<string, 'RequestRef'>;

export const asAccountId = (value: string): AccountId => value as AccountId;
export const asPersonId = (value: string): PersonId => value as PersonId;
export const asJobId = (value: string): JobId => value as JobId;
export const asEventId = (value: string): EventId => value as EventId;
export const asRequestRef = (value: string): RequestRef => value as RequestRef;
export const asSendId = (value: string): SendId => value as SendId;
