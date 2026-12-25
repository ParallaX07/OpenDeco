// Windows only (see vite.config.ts). A component test's first findBy*/waitFor can
// include the cold transform of a lazy dialog chunk, which on Windows under many
// parallel workers takes longer than testing-library's 1 s default.
if (typeof window !== "undefined") {
  const { configure } = await import("@testing-library/react");
  configure({ asyncUtilTimeout: 8_000 });
}
