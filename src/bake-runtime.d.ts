/** Canary-only virtual module provided to a Bake client entry with clientPages enabled. */
declare module 'bun:bake/client' {
  export const route: null | {
    page(): Promise<import('./bake-view').PageModule | null>
    layouts(): Promise<import('./bake-view').PageModule[]>
  }
}
