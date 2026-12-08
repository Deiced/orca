import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { enqueueNativeChatPtySend } from './native-chat-pty-send-queue'
import {
  clearConfirmDurationMs,
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'
import { afterNativeChatPasteLands, readNativeChatInputLine } from './native-chat-paste-landed'

/** `afterPasteOf`: hold this write (Enter) until the input line shows that pasted message. */
export type NativeChatObservedWrite = {
  data: string
  delayBeforeMs: number
  afterPasteOf?: string
}

export function sendNativeChatObservedWrites(
  ptyId: string,
  writes: readonly NativeChatObservedWrite[],
  options: NativeChatSendOptions & {
    stopOnUnconfirmed?: boolean
    settleDelayMs?: number
    /** Local writes wait for the provider's settlement, so a refused or partial write is never rewritten. */
    localSettlement?: true
  }
) {
  const writeOptions = {
    // Dismiss answer cards only after provider acknowledgment.
    ...(options.onDeliverySettled ? { requireWriteSettlement: true as const } : {}),
    ...(options.localSettlement ? { requireLocalWriteSettlement: true as const } : {})
  }
  return enqueueNativeChatPtySend(
    ptyId,
    writes.reduce((total, write) => total + write.delayBeforeMs, 0) +
      clearConfirmDurationMs(options) +
      (options.settleDelayMs ?? 0),
    ({
      isCancelled,
      delay,
      markSubmitted,
      markWriteStarted,
      markSubmitAttempted,
      markSubmitRefused
    }) => {
      let acknowledged = true
      let lineWasEmpty = false
      const whenReady = (write: NativeChatObservedWrite, send: () => void): void =>
        write.afterPasteOf !== undefined
          ? afterNativeChatPasteLands({
              readInputLine: options.readInputLine,
              lineWasEmpty,
              text: write.afterPasteOf,
              delay,
              submit: send
            })
          : send()
      const writeAt = (index: number): void => {
        if (isCancelled()) {
          return
        }
        const write = writes[index]
        if (!write) {
          const finish = (): void => {
            options.onDeliverySettled?.(acknowledged)
            markSubmitted(acknowledged ? 'submitted' : 'uncertain')
          }
          if (options.settleDelayMs) {
            delay(options.settleDelayMs, finish)
          } else {
            finish()
          }
          return
        }
        const send = (): void => {
          if (isCancelled()) {
            return
          }
          markWriteStarted()
          const isFinalWrite = index === writes.length - 1
          if (isFinalWrite) {
            markSubmitAttempted()
          }
          void sendRuntimePtyInputVerified(ptyId, write.data, 'driving', writeOptions)
            .then((accepted) => {
              if (isCancelled()) {
                return
              }
              if (!accepted) {
                if (isFinalWrite) {
                  markSubmitRefused()
                }
                options.onDeliverySettled?.(false)
                markSubmitted(index === 0 ? 'not-submitted' : 'uncertain')
                return
              }
              writeAt(index + 1)
            })
            // Lost acknowledgments must not replay bytes; without stopOnUnconfirmed the next write still follows.
            .catch(() => {
              if (isCancelled()) {
                return
              }
              acknowledged = false
              if (options.stopOnUnconfirmed) {
                options.onDeliverySettled?.(false)
                markSubmitted('uncertain')
                return
              }
              writeAt(index + 1)
            })
        }
        if (write.delayBeforeMs > 0) {
          delay(write.delayBeforeMs, () => whenReady(write, send))
        } else {
          whenReady(write, send)
        }
      }
      clearThenWrite(
        ptyId,
        options,
        delay,
        () => {
          lineWasEmpty = readNativeChatInputLine(options.readInputLine) === ''
          writeAt(0)
        },
        () => markSubmitted('not-submitted'),
        { writeOptions, stopOnUnconfirmed: options.stopOnUnconfirmed }
      )
    },
    { onCancelUnsubmitted: () => clearUnsubmittedAgentInput(ptyId, options) }
  )
}
