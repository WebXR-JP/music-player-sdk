/**
 * Wraps `fetch` so `globalThis` (`window` in browsers) is preserved as `this`,
 * avoiding `TypeError: Failed to execute 'fetch' on 'Window': Illegal invocation`.
 */
export function bindFetch(customFetch?: typeof fetch): typeof fetch {
  if (customFetch) {
    return (...args) => customFetch.apply(globalThis, args)
  }
  return (...args) => globalThis.fetch(...args)
}
