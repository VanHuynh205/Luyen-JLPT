import {
  DEFAULT_EXTENSIONS_CATALOG_ORIGIN as DEFAULT_EXTENSIONS_CATALOG_ORIGIN_IMPL,
  buildReleaseTauriCsp as buildReleaseTauriCspImpl,
  normalizeHttpsOrigin as normalizeHttpsOriginImpl,
  validateTauriCspConfig as validateTauriCspConfigImpl,
} from "./tauri-csp-contract.mjs";

export const DEFAULT_EXTENSIONS_CATALOG_ORIGIN: string =
  DEFAULT_EXTENSIONS_CATALOG_ORIGIN_IMPL;

export type TauriCspOptions = {
  releaseSupabaseOrigin?: string;
  extensionsCatalogOrigin?: string;
  platform?: "desktop" | "mobile";
  allowDevWs?: boolean;
};

export type BuildReleaseTauriCspParams = {
  baseCsp: string;
  releaseSupabaseOrigin: string;
  extensionsCatalogOrigin?: string;
  platform?: "desktop" | "mobile";
};

export function normalizeHttpsOrigin(raw: string, label?: string): string {
  return normalizeHttpsOriginImpl(raw, label);
}

export function validateTauriCspConfig(
  csp: string,
  options: TauriCspOptions = {},
): string[] {
  return validateTauriCspConfigImpl(csp, options);
}

export function buildReleaseTauriCsp(
  params: BuildReleaseTauriCspParams,
): string {
  return buildReleaseTauriCspImpl(params);
}
