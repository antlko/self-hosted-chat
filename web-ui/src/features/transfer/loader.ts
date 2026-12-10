let rt: Promise<typeof import('./runtime')> | null = null;
export function loadXfer(): Promise<typeof import('./runtime')> {
  rt ??= import('./runtime').catch((e: unknown) => {
    rt = null;
    throw e;
  });
  return rt;
}
