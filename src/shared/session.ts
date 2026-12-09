/** Session partitions for device screens. Everything in them stays in the app's profile on this computer. */
export const SHARED_PARTITION = 'persist:viewtuned'

/** `null` = the shared login used by every screen. Otherwise a device's own login. */
export function partitionFor(deviceId: string | null): string {
  return deviceId ? `${SHARED_PARTITION}-${deviceId.replace(/[^a-z0-9-]/gi, '')}` : SHARED_PARTITION
}

export function isDevicePartition(partition: unknown): partition is string {
  return typeof partition === 'string' && /^persist:viewtuned(-[a-z0-9-]{1,64})?$/i.test(partition)
}
