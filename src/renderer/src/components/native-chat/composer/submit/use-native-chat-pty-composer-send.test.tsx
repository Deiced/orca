// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { NATIVE_CHAT_SUBMIT } from '../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { useNativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

// Real composer send, send lifecycle, sender, queue and pending store; only the two renderer
// PTY-input functions are fake, over a one-line model of the agent's input line.
type Ack = 'accept' | 'refuse' | 'lose' | 'hold'
type PtyModel = {
  line: string
  plan: string[]
  writes: { data: string; settle: (value: boolean | Error) => void }[]
  plainWrites: string[]
}
const pty = vi.hoisted((): PtyModel => ({ line: '', plan: [], writes: [], plainWrites: [] }))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: (_ptyId: string, data: string) =>
    new Promise<boolean>((resolve, reject) => {
      const land = (): void => {
        // A control-only write is Enter or a line clear; either empties the line.
        const controlOnly = [...data].every((char) => char < ' ' || char === '\u007f')
        pty.line = controlOnly
          ? ''
          : pty.line + data.replaceAll('\u001b[200~', '').replaceAll('\u001b[201~', '')
      }
      const settle = (value: boolean | Error): void => {
        if (value === true) {
          land()
        }
        if (value instanceof Error) {
          reject(value)
        } else {
          resolve(value)
        }
      }
      pty.writes.push({ data, settle })
      const ack = pty.plan.shift() ?? 'accept'
      if (ack === 'accept') {
        settle(true)
      } else if (ack === 'refuse') {
        settle(false)
      } else if (ack === 'lose') {
        land()
        settle(new Error('PTY write acknowledgment unavailable'))
      }
    })
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-input-send', () => ({
  sendRuntimePtyInput: (_ptyId: string, data: string) => {
    pty.plainWrites.push(data)
    return true
  }
}))

const TEXT = 'ship it'
const BEFORE: NativeChatMessage = {
  id: 'before',
  role: 'assistant',
  timestamp: 1,
  source: 'transcript',
  blocks: [{ type: 'text', text: 'Ready.' }]
}
const ANSWERED: NativeChatMessage[] = [
  BEFORE,
  {
    id: 'user',
    role: 'user',
    timestamp: 2,
    source: 'transcript',
    blocks: [{ type: 'text', text: TEXT }]
  },
  {
    id: 'reply',
    role: 'assistant',
    timestamp: 3,
    source: 'transcript',
    blocks: [{ type: 'text', text: 'Shipped.' }]
  }
]

let paneCount = 0

function renderComposer(initialMessages: NativeChatMessage[] = [BEFORE]) {
  const paneKey = `pane-${++paneCount}`
  const ptyId = `pty-${paneCount}`
  const resend = vi.fn(() => true)
  const handle: NativeChatComposerHandle = {
    resend,
    insertAgentReferences: () => false,
    focus: () => false,
    insertTypedText: () => false,
    acceptsText: () => false,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {},
    contains: () => false
  }
  const composerRef = { current: handle }
  return renderHook(
    ({
      inputOwnedByCard,
      messages
    }: {
      inputOwnedByCard: boolean
      messages: NativeChatMessage[]
    }) => {
      const delivery = useNativeChatPendingDelivery({
        paneKey,
        agent: 'codex',
        composerRef,
        // A ready read with a session id makes an empty transcript authoritative.
        session: { messages, readPhase: 'ready', sessionId: 'session-1' }
      })
      const { trackPendingSend } = useNativeChatSendLifecycle(
        'tab',
        ptyId,
        delivery.cancel,
        inputOwnedByCard
      )
      const send = useNativeChatPtyComposerSend({
        agent: 'codex',
        draft: TEXT,
        draftScopeKey: paneKey,
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraft: null,
        launchDraftResolved: true,
        readTerminalDraft: () => pty.line,
        resolveTarget: () => ({ ptyId }),
        classifySend: () => 'chat',
        onOptimisticSend: delivery.record,
        optimisticSendOutcome: delivery,
        sessionOptionsSurface: null,
        terminalTabId: 'tab',
        trackPendingSend,
        setDraft: () => {},
        setCaret: () => {},
        clearSkillOrigin: () => {},
        clearImageAttachments: () => {},
        setNotice: () => {}
      })
      return { delivery, send }
    },
    { initialProps: { inputOwnedByCard: false, messages: initialMessages } }
  )
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function plan(...acks: Ack[]): void {
  pty.plan = acks
}

const enterWrites = (): number =>
  pty.writes.filter((write) => write.data === NATIVE_CHAT_SUBMIT).length

beforeEach(() => {
  vi.useFakeTimers()
  pty.line = ''
  pty.plan = []
  pty.writes = []
  pty.plainWrites = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PTY composer send outcome', () => {
  it('marks a first refused body "Message not sent"', async () => {
    plan('refuse')
    const { result } = renderComposer()
    act(() => void result.current.send())
    await advance(100)

    expect(enterWrites()).toBe(0)
    expect(result.current.delivery.pending[0]?.delivery).toBe('rejected')
  })

  it('flags a lost body acknowledgment at once, without Enter or the transcript hold', async () => {
    plan('lose')
    const { result } = renderComposer()
    act(() => void result.current.send())
    await advance(0)

    expect(enterWrites()).toBe(0)
    const [entry] = result.current.delivery.pending
    expect(entry?.delivery).toBe('unconfirmed')
    const notice = result.current.delivery.notices.get(`pending:${entry?.id}`)
    expect(notice).toMatchObject({
      onSend: expect.any(Function),
      onEdit: expect.any(Function),
      onDismiss: expect.any(Function)
    })
  })

  it('holds a send whose Enter acknowledgment was lost for the transcript', async () => {
    plan('accept', 'lose')
    const { result } = renderComposer()
    act(() => void result.current.send())
    await advance(1000)

    expect(enterWrites()).toBe(1)
    const [entry] = result.current.delivery.pending
    expect(entry?.delivery).toBeUndefined()
    expect(entry?.writeUnconfirmedAt).toBeDefined()
    expect(result.current.delivery.notices.size).toBe(0)
  })

  it('flags a refused final Enter at once instead of waiting for the transcript', async () => {
    plan('accept', 'refuse')
    const { result } = renderComposer()
    act(() => void result.current.send())
    // Body, the 500 ms submit delay and the paste-landed re-read; the 20 s hold never advances.
    await advance(1000)

    expect(enterWrites()).toBe(1)
    const [entry] = result.current.delivery.pending
    expect(entry?.delivery).toBe('unconfirmed')
    expect(entry?.writeUnconfirmedAt).toBeUndefined()
  })
})

describe('prompt card taking the input', () => {
  it('keeps a send whose Enter was already handed off, and lets the transcript confirm it', async () => {
    plan('accept', 'hold')
    const { result, rerender } = renderComposer()
    act(() => void result.current.send())
    await advance(1000)
    expect(enterWrites()).toBe(1)

    rerender({ inputOwnedByCard: true, messages: [BEFORE] })
    await act(async () => {
      pty.writes.find((write) => write.data === NATIVE_CHAT_SUBMIT)?.settle(true)
      await vi.advanceTimersByTimeAsync(0)
    })

    const [entry] = result.current.delivery.pending
    expect(entry?.delivery).toBeUndefined()
    expect(result.current.delivery.notices.size).toBe(0)
    // Retirement typed nothing under the card.
    expect(pty.plainWrites).toEqual([])

    rerender({ inputOwnedByCard: true, messages: ANSWERED })
    await advance(0)
    expect(result.current.delivery.pending).toEqual([])
  })

  it('still says "Message not sent" when the card arrives before any of the message was written', async () => {
    pty.line = 'old draft'
    // The leading clear is held, so the body has not started when the card arrives.
    plan('hold')
    const { result, rerender } = renderComposer()
    act(() => void result.current.send())
    await advance(0)

    rerender({ inputOwnedByCard: true, messages: [BEFORE] })
    await advance(0)

    expect(pty.writes).toHaveLength(1)
    expect(result.current.delivery.pending[0]?.delivery).toBe('rejected')
  })
})

describe('transcript hold after a lost Enter acknowledgment', () => {
  it('lets the transcript confirm a first send in an empty chat', async () => {
    plan('accept', 'lose')
    const { result, rerender } = renderComposer([])
    act(() => void result.current.send())
    await advance(1000)
    expect(result.current.delivery.pending[0]?.writeUnconfirmedAt).toBeDefined()

    rerender({ inputOwnedByCard: false, messages: ANSWERED.slice(1) })
    await advance(0)
    expect(result.current.delivery.pending).toEqual([])
  })

  it('flags the send once the hold expires without a matching transcript row', async () => {
    plan('accept', 'lose')
    const { result } = renderComposer([])
    act(() => void result.current.send())
    await advance(1000)
    expect(result.current.delivery.pending[0]?.delivery).toBeUndefined()

    await advance(20_000)
    expect(result.current.delivery.pending[0]?.delivery).toBe('unconfirmed')
  })
})
