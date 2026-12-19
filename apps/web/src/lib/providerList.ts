import { BUILTIN_PROVIDERS } from "@companion/harness/registry";

/** The provider every model picker lists first: local inference is the
 *  default, and the server behind it may be Ollama, llama.cpp or another. */
export const LOCAL_PROVIDER = "ollama";

/** Built-in providers with the local one first. */
export const orderedProviders = [...BUILTIN_PROVIDERS].sort(
  (a, b) => Number(b.id === LOCAL_PROVIDER) - Number(a.id === LOCAL_PROVIDER),
);

/** The owner's name for a provider, as Settings > Models saved it ("Local
 *  Inference"), else the vendor's. One name per provider, everywhere. */
export const providerLabel = (id: string, displayNames: Record<string, string>): string =>
  displayNames[id]?.trim() || BUILTIN_PROVIDERS.find((p) => p.id === id)?.name || id;
