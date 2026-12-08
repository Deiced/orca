export type NativeChatOptimisticSendOutcome = {
  /** The host refused the write: mark the echo "Message not sent". */
  reject: (pendingId: string) => void
  /** Enter was handed off but its acknowledgment is unknown: hold the echo, then flag it unconfirmed. */
  holdUnconfirmed: (pendingId: string) => void
  /** Part of the message may be on the input line but Enter never reached it: flag it unconfirmed now. */
  markUnconfirmed: (pendingId: string) => void
}
