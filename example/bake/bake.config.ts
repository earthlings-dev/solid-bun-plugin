import { solidBake } from '@earthlings/solid-bun-plugin/bake'

export default { plugins: [solidBake({ sourceRoots: ['./app/pages', '../src'] })] }
