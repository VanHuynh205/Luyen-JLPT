import { validateTauriCspConfig as validateTauriCspConfigImpl } from "./tauri-csp-contract.mjs";

export function validateTauriCspConfig(
  csp: string,
  options: { releaseSupabaseOrigin?: string },
): string[] {
  return validateTauriCspConfigImpl(csp, options);
}
