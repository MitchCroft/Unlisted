import type { FastifyReply } from 'fastify';
import { refuse } from './shared-route.js';

/** The same for everybody, also when there is nothing to wait for because the thing does not exist. */
export function askToWait(reply: FastifyReply, seconds: number): FastifyReply {
  return refuse(reply.header('retry-after', seconds), {
    statusCode: 429,
    message: `There were too many tries. Try again ${inWords(seconds)}`,
    reason: 'wait',
    details: { seconds },
  });
}

const inWords = (seconds: number): string => {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? 'in a minute' : `in ${String(minutes)} minutes`;
};
