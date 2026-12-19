import { isServer } from '@solidjs/web'

const element = document.getElementById('root')
if (!element || isServer) throw new Error('Expected the browser seat root.')

/** Both browser entries require a mount point and the browser renderer. */
export const root = element
