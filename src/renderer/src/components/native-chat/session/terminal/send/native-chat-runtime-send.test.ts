import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildNativeChatPasteBytes,
  NATIVE_CHAT_SUBMIT
} from '../../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import { sendNativeChatMessage } from './native-chat-runtime-send'
import { sendNativeChatMessageWithImageAttachments } from './native-chat-runtime-image-send'

// The real sender, queue and verifier run; only the preload PTY bridge is fake.
vi.mock('@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction', () => ({
  noteTerminalWebglAtlasTyping: () => undefined
}))
const remote = vi.hoisted((): { sends: Record<string, unknown>[] } => ({ sends: [] }))
vi.mock('@/runtime/hosted-terminals/identity/remote-runtime-pty-owner', () => ({
  getRemoteRuntimePtyOwner: (ptyId: string) =>
    ptyId.startsWith('remote-') ? { target: { kind: 'environment' }, terminal: ptyId } : null
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, params: Record<string, unknown>) => {
    remote.sends.push(params)
    return { send: { accepted: true } }
  }
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-input-recording', () => ({
  recordRuntimeTerminalInputForPtyId: () => undefined
}))

type Ack = 'accept' | 'refuse' | 'lose' | 'hold'
type Write = { data: string; options: unknown; settle: (value: boolean | Error) => void }

let writes: Write[] = []
let plainWrites: string[] = []
let acks: Ack[] = []
let ptyCount = 0
// A fresh PTY per test keeps a held write from queueing the next test behind it.
const nextPty = (): string => `pty-${++ptyCount}`

function stubPtyBridge(): void {
  vi.stubGlobal('window', {
    api: {
      pty: {
        writeAccepted: (_id: string, data: string, _kind: string, options?: unknown) =>
          new Promise<boolean>((resolve, reject) => {
            const write: Write = {
              data,
              options,
              settle: (value) => (value instanceof Error ? reject(value) : resolve(value))
            }
            writes.push(write)
            const ack = acks.shift() ?? 'accept'
            if (ack === 'accept') {
              resolve(true)
            } else if (ack === 'refuse') {
              resolve(false)
            } else if (ack === 'lose') {
              reject(new Error('PTY write acknowledgment unavailable: partial_write'))
            }
          }),
        write: (_id: string, data: string) => {
          plainWrites.push(data)
        }
      }
    }
  })
}

const enterWritten = (): boolean => writes.some((write) => write.data === NATIVE_CHAT_SUBMIT)

beforeEach(() => {
  vi.useFakeTimers()
  writes = []
  plainWrites = []
  acks = []
  remote.sends = []
  stubPtyBridge()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('sendNativeChatMessage', () => {
  it('waits for the local provider to settle the body and never falls back to a whole rewrite', async () => {
    acks = ['refuse']
    const handle = sendNativeChatMessage(nextPty(), 'hello', { clearInput: '' })
    await vi.advanceTimersByTimeAsync(2000)

    expect(writes[0]?.options).toEqual({ requireWriteSettlement: true })
    expect(plainWrites).toEqual([])
    expect(enterWritten()).toBe(false)
    await expect(handle.outcome).resolves.toBe('not-submitted')
  })

  it('stops before Enter when the body acknowledgment is lost', async () => {
    acks = ['lose']
    const handle = sendNativeChatMessage(nextPty(), 'hello', { clearInput: '' })
    await vi.advanceTimersByTimeAsync(2000)

    expect(enterWritten()).toBe(false)
    await expect(handle.outcome).resolves.toBe('uncertain')
    expect(handle.submitMayHaveLanded()).toBe(false)
  })

  it('starts the Enter delay only after the body write settled', async () => {
    acks = ['hold']
    const handle = sendNativeChatMessage(nextPty(), 'hello', { clearInput: '' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(enterWritten()).toBe(false)

    writes[0].settle(true)
    await vi.advanceTimersByTimeAsync(499)
    expect(enterWritten()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(enterWritten()).toBe(true)
    await expect(handle.outcome).resolves.toBe('submitted')
  })

  it('does not clear the line when cancelled while Enter awaits its acknowledgment', async () => {
    acks = ['accept', 'accept', 'hold']
    const handle = sendNativeChatMessage(nextPty(), 'hello', { clearInput: '\u0015' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(enterWritten()).toBe(true)

    handle.cancel()
    await vi.advanceTimersByTimeAsync(2000)

    expect(plainWrites).toEqual([])
    await expect(handle.outcome).resolves.toBe('uncertain')
    expect(handle.submitMayHaveLanded()).toBe(true)
  })

  it('still clears a cancelled body whose Enter was never handed off', async () => {
    const handle = sendNativeChatMessage(nextPty(), 'hello', { clearInput: '\u0015' })
    await vi.advanceTimersByTimeAsync(200)
    expect(writes.map((write) => write.data)).toContain(buildNativeChatPasteBytes('hello'))
    expect(enterWritten()).toBe(false)

    handle.cancel()
    await vi.advanceTimersByTimeAsync(2000)

    expect(plainWrites).toHaveLength(1)
    expect(enterWritten()).toBe(false)
  })
})

describe('sendNativeChatMessageWithImageAttachments', () => {
  it('stops before Enter when the caption is refused after an accepted image', async () => {
    acks = ['accept', 'refuse']
    const handle = sendNativeChatMessageWithImageAttachments(
      'codex',
      nextPty(),
      'caption',
      ['/tmp/shot.png'],
      { clearInput: '' }
    )
    await vi.advanceTimersByTimeAsync(2000)

    expect(writes).toHaveLength(2)
    expect(plainWrites).toEqual([])
    expect(enterWritten()).toBe(false)
    await expect(handle.outcome).resolves.toBe('uncertain')
    expect(handle.submitMayHaveLanded()).toBe(false)
  })
})

describe('leading line clear', () => {
  const withOldLine = { clearInput: '', readInputLine: () => 'old draft' }

  it('settles the clear like the body and stops before the body when it is refused', async () => {
    acks = ['refuse']
    const handle = sendNativeChatMessage(nextPty(), 'hello', withOldLine)
    await vi.advanceTimersByTimeAsync(2000)

    expect(writes.map((write) => write.data)).toEqual([''])
    expect(writes[0].options).toEqual({ requireWriteSettlement: true })
    expect(plainWrites).toEqual([])
    await expect(handle.outcome).resolves.toBe('not-submitted')
  })

  it('stops before the body when the clear acknowledgment is lost', async () => {
    // The clear was handed off and may still land; the message itself was never written.
    acks = ['lose']
    const settled = vi.fn()
    const handle = sendNativeChatMessage(nextPty(), 'hello', {
      ...withOldLine,
      onDeliverySettled: settled
    })
    await vi.advanceTimersByTimeAsync(2000)

    expect(writes).toHaveLength(1)
    expect(settled).toHaveBeenCalledWith(false)
    await expect(handle.outcome).resolves.toBe('not-submitted')
  })
})

describe('remote terminals', () => {
  it('keep the ordinary acknowledgment for chat sends and settle only answer replies', async () => {
    // Without a readable input line both callers send the bounded line clear first.
    const chat = sendNativeChatMessage('remote-chat', 'hello')
    await vi.advanceTimersByTimeAsync(1000)
    await expect(chat.outcome).resolves.toBe('submitted')
    expect(remote.sends).toHaveLength(3)
    expect(remote.sends.some((params) => 'requireWriteSettlement' in params)).toBe(false)

    remote.sends = []
    const answer = sendNativeChatMessage('remote-answer', 'Yes', { onDeliverySettled: () => {} })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(answer.outcome).resolves.toBe('submitted')
    expect(remote.sends).toHaveLength(3)
    expect(remote.sends.every((params) => params.requireWriteSettlement === true)).toBe(true)
  })
})
