import { accountRoutes } from './accounts.js';
import { auditRoutes } from './audit.js';
import { connectingRoutes } from './connecting.js';
import { letterRoutes } from './letters.js';
import { linkRoutes } from './links.js';
import { mailboxRoutes } from './mailbox.js';
import { mailServerRoutes } from './mail-servers.js';
import { messageRoutes } from './messages.js';
import { onHoldRoutes } from './on-hold.js';
import { peopleRoutes } from './people.js';
import { placeRoutes } from './places.js';
import { replyRoutes } from './replies.js';
import { requestRoutes } from './requests.js';
import { sessionRoutes } from './session.js';
import { startCheckRoutes } from './start-check.js';

export type * from './accounts.js';
export type * from './audit.js';
export type * from './connecting.js';
export * from './errors.js';
export type * from './letters.js';
export { LONGEST_LINK_TOKEN } from './links.js';
export type * from './links.js';
export type * from './mailbox.js';
export type * from './mail-servers.js';
export type * from './messages.js';
export type * from './on-hold.js';
export type * from './people.js';
export { placeListOf } from './places.js';
export type * from './places.js';
export type * from './replies.js';
export type * from './requests.js';
export type { AnswerOf, Asks, IsoTime, Route, WhoMayCall } from './route.js';
export * from './signing-in.js';
export type * from './start-check.js';
export {
  check as checkShape,
  type Checked,
  type FieldProblem,
  type Meant,
  type Shape,
} from './shape.js';

/**
 * Everything that the screens can ask the server for. Both sides take the address, who may call it and what
 * goes in from here, so they cannot come apart.
 */
export const ROUTES = {
  ...sessionRoutes,
  ...connectingRoutes,
  ...placeRoutes,
  ...peopleRoutes,
  ...mailboxRoutes,
  ...requestRoutes,
  ...letterRoutes,
  ...replyRoutes,
  ...messageRoutes,
  ...onHoldRoutes,
  ...accountRoutes,
  ...linkRoutes,
  ...mailServerRoutes,
  ...startCheckRoutes,
  ...auditRoutes,
} as const;
export type RouteName = keyof typeof ROUTES;
