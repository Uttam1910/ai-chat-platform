import type { MessageQuota } from '../chat/quota.js';
import type { Principal } from '../../middleware/principal.js';
import { consumeGuestMessage, refundGuestMessage } from './guest.service.js';

/**
 * Binds the generic chat allowance to a guest session.
 *
 * Returns `undefined` for a signed-in user, which is what makes the quota
 * genuinely optional in `ChatService`: account holders take exactly the same
 * code path they did before guest mode existed.
 */
export function quotaFor(principal: Principal): MessageQuota | undefined {
  if (!principal.isGuest || !principal.guestSessionId) return undefined;

  const sessionId = principal.guestSessionId;
  return {
    async consume() {
      await consumeGuestMessage(sessionId);
    },
    async refund(reason) {
      await refundGuestMessage(sessionId, reason);
    },
  };
}
