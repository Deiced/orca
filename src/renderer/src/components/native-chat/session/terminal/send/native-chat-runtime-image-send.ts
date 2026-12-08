import {
  sendNativeChatObservedWrites,
  type NativeChatObservedWrite
} from './native-chat-observed-send'
import {
  agentImagePasteWrites,
  getAgentImageHandling
} from '../../../../../../../shared/native-chat/input/composer/agent-image-paste'
import { agentImagePastePath } from '../../../../../../../shared/native-chat/input/composer/agent-image-paste-path'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { NATIVE_CHAT_SUBMIT_DELAY_MS } from '../../../../../../../shared/native-chat/input/questions/native-chat-answer-stepping'
import {
  buildNativeChatImagePasteBytes,
  buildNativeChatPasteBytes,
  NATIVE_CHAT_SUBMIT
} from '../../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import type { NativeChatPtySendQueueHandle } from './native-chat-pty-send-queue'
import type { NativeChatSendOptions } from './native-chat-input-clear'
import { sendNativeChatMessage } from './native-chat-runtime-send'

export const NATIVE_CHAT_IMAGE_ATTACHMENT_SETTLE_MS = 300

export function sendNativeChatMessageWithImageAttachments(
  agent: AgentType,
  ptyId: string,
  text: string,
  imagePaths: readonly string[],
  options?: NativeChatSendOptions
): NativeChatPtySendQueueHandle {
  if (imagePaths.length === 0) {
    return sendNativeChatMessage(ptyId, text, options)
  }
  const trimmedText = text.trim()
  const writes: NativeChatObservedWrite[] = agentImagePasteWrites(
    agent,
    imagePaths.map((path) => buildNativeChatImagePasteBytes(agentImagePastePath(agent, path))),
    trimmedText.length > 0
  ).map((data) => ({ data, delayBeforeMs: 0 }))
  const mentions = typedImageMentions(agent, writes)
  if (trimmedText) {
    writes.push({
      data: buildNativeChatPasteBytes(text),
      delayBeforeMs: NATIVE_CHAT_IMAGE_ATTACHMENT_SETTLE_MS
    })
  }
  writes.push({
    data: NATIVE_CHAT_SUBMIT,
    delayBeforeMs: NATIVE_CHAT_SUBMIT_DELAY_MS,
    afterPasteOf: mentions + text
  })
  // Each image and the body must be accepted before the next write; Enter never follows an unconfirmed one.
  return sendNativeChatObservedWrites(ptyId, writes, {
    ...options,
    stopOnUnconfirmed: true,
    localSettlement: true
  })
}

/** Agents without image paste get `@path` mentions, which their input line shows as text. */
function typedImageMentions(agent: AgentType, writes: readonly { data: string }[]): string {
  if (getAgentImageHandling(agent) === 'attachment') {
    return ''
  }
  return writes
    .map((write) => write.data.replace(BRACKETED_PASTE_START, '').replace(BRACKETED_PASTE_END, ''))
    .join('')
}
