// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatSessionOptionCommand } from './use-native-chat-session-option-command'

// Real option-command hook, sender and queue; only the renderer PTY-input function is fake.
const pty = vi.hoisted((): { plan: ('accept' | 'refuse' | 'lose')[] } => ({ plan: [] }))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: async () => {
    const ack = pty.plan.shift() ?? 'accept'
    if (ack === 'lose') {
      throw new Error('PTY write acknowledgment unavailable')
    }
    return ack === 'accept'
  }
}))

let ptyCount = 0

async function dispatchModelCommand(): Promise<string> {
  const ptyId = `pty-${++ptyCount}`
  const { result } = renderHook(() =>
    useNativeChatSessionOptionCommand({
      agent: 'claude',
      disabled: false,
      resolveTarget: () => ({ ptyId })
    })
  )
  let message = ''
  await act(async () => {
    const dispatched = Promise.resolve(result.current.dispatch('/model sonnet')).catch(
      (error: Error) => {
        message = error.message
      }
    )
    await vi.advanceTimersByTimeAsync(2000)
    await dispatched
  })
  return message
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('reports a refused command as not accepted', async () => {
  // Line clear accepted, command text refused.
  pty.plan = ['accept', 'refuse']
  expect(await dispatchModelCommand()).toBe('The terminal did not accept the command.')
})

it('does not call a command refused when its acknowledgment was lost', async () => {
  pty.plan = ['accept', 'lose']
  expect(await dispatchModelCommand()).toBe(
    'The command may not have reached the terminal. Open the terminal to check.'
  )
})
