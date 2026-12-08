/**
 * The window's last read of registered WSL distros and their versions, for the bridge cards. Read
 * through `listDistros` (the registry plus `wsl -l --running`), which never boots a distro.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import type { WslBridgeDistroRegistry } from './wsl-bridge-removal-notice-eligibility'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

export const useWslBridgeDistroRegistry = create<{ registry: WslBridgeDistroRegistry }>(() => ({
  registry: null
}))

let inFlight = false

/** Re-reads the registry; a failed read keeps the last answer. */
export function refreshWslBridgeDistroRegistry(): void {
  const api = window.api.runtimeEnvironments?.wslHosts
  // Focus and visibility fire together; one read answers both.
  if (!api || inFlight) {
    return
  }
  inFlight = true
  void api
    .listDistros()
    .then((distros) => {
      const key = (name: string): string => wslMoveOrchestratorDistroKey(name)
      useWslBridgeDistroRegistry.setState({
        registry: {
          registered: new Set(distros.map((distro) => key(distro.name))),
          wsl1: new Set(distros.filter((d) => d.version === 1).map((d) => key(d.name)))
        }
      })
    })
    .catch(() => {})
    .finally(() => {
      inFlight = false
    })
}

/** Reads once while bridge projects exist; `onFocus` re-reads on window focus (a WSL 1 card waits on a conversion). */
export function useWslBridgeDistroRegistryRefresh(enabled: boolean, onFocus: boolean): void {
  useEffect(() => {
    if (enabled) {
      refreshWslBridgeDistroRegistry()
    }
  }, [enabled])
  useEffect(() => {
    if (!enabled || !onFocus) {
      return
    }
    window.addEventListener('focus', refreshWslBridgeDistroRegistry)
    return () => window.removeEventListener('focus', refreshWslBridgeDistroRegistry)
  }, [enabled, onFocus])
}
