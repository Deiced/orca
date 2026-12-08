import { getOptionalEmailAccountInlineLabel } from '../../../shared/agent-accounts/managed-account-display-names'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  markAntigravityVaultAccountSignedOut,
  stopOnwardSwitchCuts,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchSkip,
  AutomaticSwitchAdapter
} from './automatic-switch-adapter'
import {
  countAutomaticSwitchOutMarkers,
  isOnwardSwitchCutEligible
} from './automatic-switch-onward'

export function buildOnwardSwitchCut(
  id: string,
  record: AgentSessionRecord,
  cut: HostUsageLimitCut & { turnEndedAt: number },
  cutId: string,
  adapter: AutomaticSwitchAdapter | undefined
): AutomaticAccountSwitchCut | undefined {
  if (!cut.signedOut) {
    return undefined
  }
  const failedLaunch = usageLimitCutLaunch(record.launchedAccount, cut.signedOut.fence)
  const onwardAccountId = adapter?.onwardAccount?.(cutId, record, failedLaunch.accountId)
  const cutLaunch = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  if (
    !onwardAccountId ||
    (cutLaunch.accountId !== undefined && onwardAccountId === cutLaunch.accountId)
  ) {
    return undefined
  }
  return {
    id,
    record,
    cut,
    home: failedLaunch.home ?? record.accountHome,
    launchedAccountId: onwardAccountId,
    onward: { accountId: onwardAccountId, signedOutAt: cut.signedOut.at }
  }
}

export function onwardSwitchMeta(
  onward: boolean,
  handled: ReadonlySet<string>,
  cuts: readonly AutomaticAccountSwitchCut[],
  cutIdOf: (cut: AutomaticAccountSwitchCut) => string,
  fromLabel: string | undefined
): { onwardFrom?: string; onwardHop?: number } {
  return onward
    ? {
        ...(fromLabel ? { onwardFrom: fromLabel } : {}),
        onwardHop:
          Math.max(...cuts.map((e) => countAutomaticSwitchOutMarkers(handled, cutIdOf(e)))) + 1
      }
    : {}
}

export function filterManagedSwitchCuts(
  cuts: readonly AutomaticAccountSwitchCut[],
  after: number,
  now: number,
  id: string | null,
  accountCount: number,
  handled: ReadonlySet<string>,
  cutIdOf: (cut: AutomaticAccountSwitchCut) => string,
  cutResetAt: (cut: AutomaticAccountSwitchCut['cut'], now: number) => number,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
): { onward: boolean; pending: AutomaticAccountSwitchCut[] } {
  const eligible = cuts.filter((c) => {
    if (
      c.cut.chain !== 0 ||
      c.cut.turnEndedAt <= after ||
      c.cut.turnEndedAt > now ||
      !isCurrent(c)
    ) {
      return false
    }
    return c.onward
      ? id !== null &&
          c.onward.accountId === id &&
          isOnwardSwitchCutEligible(handled, cutIdOf(c), id, accountCount)
      : cutResetAt(c.cut, now) > now &&
          (c.launchedAccountId === undefined || c.launchedAccountId === id) &&
          !handled.has(cutIdOf(c))
  })
  const onward = eligible.some((c) => c.onward !== undefined)
  return { onward, pending: eligible.filter((c) => Boolean(c.onward) === onward) }
}

export async function prepareAgyOnwardCut(
  ctx: {
    trigger: AutomaticAccountSwitchCut
    cutId: string
    source: string
    handled: ReadonlySet<string>
    snapshot: {
      selected: { email: string | null; displayName?: string; updatedAt: number }
      accountCount: number
    }
    service: Parameters<typeof markAntigravityVaultAccountSignedOut>[0]
    stillValid: () => boolean
  },
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (
      patch: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>
    ) => void
    flushState: () => Promise<void>
  },
  onSettingsUpdated: () => void,
  reasons: AutomaticAccountSwitchSkip[]
) {
  const { trigger, cutId, source, handled, snapshot, service, stillValid } = ctx
  if (!trigger.onward) {
    return {
      skip: false as const,
      pushReason: async (reason: AutomaticAccountSwitchSkipReason) => {
        reasons.push({ cut: trigger, reason })
      }
    }
  }
  const hop = countAutomaticSwitchOutMarkers(handled, cutId) + 1
  if (
    !isOnwardSwitchCutEligible(handled, cutId, source, snapshot.accountCount) ||
    snapshot.selected.updatedAt > trigger.onward.signedOutAt ||
    (await markAntigravityVaultAccountSignedOut(service, source, trigger.onward.signedOutAt)) !==
      true ||
    !stillValid()
  ) {
    return { skip: true as const }
  }
  const label = getOptionalEmailAccountInlineLabel(snapshot.selected, 'Google account')
  return {
    skip: false as const,
    hop,
    label,
    pushReason: async (reason: AutomaticAccountSwitchSkipReason) => {
      reasons.push(
        ...stopOnwardSwitchCuts(
          deps.settings(),
          'antigravity',
          [trigger],
          () => cutId,
          reason,
          label,
          hop,
          deps.saveState
        ).reasons
      )
      onSettingsUpdated()
      await deps.flushState()
    }
  }
}
