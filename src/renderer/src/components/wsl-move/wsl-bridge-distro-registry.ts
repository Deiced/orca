/**
 * The window's last read of registered WSL distros and their versions, for the bridge cards. Read
 * through `listDistros` (the registry plus `wsl -l --running`), which never boots a distro.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import {
  wslBridgeDistroRegistryFrom,
  type WslBridgeDistroRegistry
} from './wsl-bridge-removal-notice-eligibility'

export const useWslBridgeDistroRegistry = create<{ registry: WslBridgeDistroRegistry }>(() => ({
  registry: null
}))

let inFlight = false

/** Re-reads the registry; a failed or empty read leaves it unknown (null). */
export function refreshWslBridgeDistroRegistry(): void {
  const api = window.api.runtimeEnvironments?.wslHosts
  // Focus can fire again before a read returns; one read answers both.
  if (!api || inFlight) {
    return
  }
  inFlight = true
  void api
    .listDistros()
    .then((distros) => {
      useWslBridgeDistroRegistry.setState({ registry: wslBridgeDistroRegistryFrom(distros) })
    })
    // A failed read is unknown too, so nothing is filtered as gone on it.
    .catch(() => useWslBridgeDistroRegistry.setState({ registry: null }))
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
