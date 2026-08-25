/**
 * A spendable allowance on chat requests.
 *
 * `ChatService` knows only this interface — not what a guest is, nor what a
 * plan is. Guest mode supplies one implementation today; a free/pro tier would
 * supply another without the chat pipeline changing.
 *
 * The contract is two-sided on purpose:
 *
 *   `consume()` is called *before* any row is written, so a refused request
 *   leaves nothing behind.
 *
 *   `refund()` is called when a consumed request produced no output at all —
 *   the provider was unreachable, refused, or died before the first token.
 *   Charging for an answer that never arrived is indefensible, and an anonymous
 *   visitor has no way to appeal it.
 *
 * Partial output is *not* refunded. Some of the answer arrived and the provider
 * billed us for it; the visitor got something they can read and continue from.
 */
export interface MessageQuota {
  consume(): Promise<void>;
  refund(reason: string): Promise<void>;
}
