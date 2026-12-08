import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { AutomaticAccountSwitchSkipReason } from './automatic-switch-reason'

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticAccountSwitchCut = {
  id: string
  record: AgentSessionRecord
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
  /** Set when hopping onward from a switched-to account that failed sign-in on continue. */
  onward?: { accountId: string; signedOutAt: number }
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: AutomaticAccountSwitchSkipReason
  /** Present when an onward hop stopped on this signed-out account. */
  onwardFrom?: string
  hop?: number
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedFrom?: string
      movedTo?: string
      hop?: number
      handled?: readonly AutomaticAccountSwitchCut[]
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | { reasons: readonly AutomaticAccountSwitchSkip[] }

export type AutomaticSwitchAdapter = {
  provider: AutomaticSwitchProvider
  label: string
  after(): number
  idle(): boolean
  stateKey(now: number): string
  holdsAcquire?: boolean
  /** Returns the currently selected host account id when `cutId` is eligible for an onward hop. */
  onwardAccount?: (
    cutId: string,
    record: AgentSessionRecord,
    failedAccountId: string | undefined
  ) => string | undefined
  /** True while a signed-out continue's failing account is still selected and not re-authenticated. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string
  ) => boolean
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
