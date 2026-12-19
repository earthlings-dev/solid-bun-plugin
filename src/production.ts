/** Inline constants across the Solid runtime modules before Bun hashes and splits the browser graph. */
export const browserProduction = {
  development: false,
  treeShaking: true,
  minify: { syntax: true, whitespace: true, identifiers: true, restructure: true },
  define: { __SOLID_SERVER_COMPONENTS__: 'false' },
} as const satisfies Partial<Bun.BuildConfig>
