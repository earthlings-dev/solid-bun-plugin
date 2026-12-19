/** Opt into Solid's Rust compiler in Bun's parser threads. Build the addon before using this entry. */
import type { BunPlugin } from 'bun'

import { components } from './components'
import { SolidError } from './diagnostics'
import type { SolidOptions } from './options'

/** Compile regular source-root JSX and TSX on Linux x64. Supply the compiled .node path explicitly. */
export function solidNative(options: SolidOptions, addon: string): BunPlugin {
  if (addon === undefined) throw new SolidError('setup', 'Supply the native addon path.')
  return components(options, undefined, addon)
}
