import { createContext, useContext } from "react";

export type NamePrefixes = { samplePrefix?: string; specimenPrefix?: string };
export const PrefixContext = createContext<NamePrefixes>({});

// Leave space for the appended number and, for plate batches, a second
// specimen number after resolving a collision with an existing specimen.
export const prefixLimits = { samplePrefix: 110, specimenPrefix: 22 } as const;
export function cleanPrefix(raw: unknown, field: keyof NamePrefixes) {
  if (typeof raw !== "string" || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return;
  const value = raw.trim().normalize("NFC");
  const check = value.normalize("NFKC");
  if (!value || [...value].length > prefixLimits[field] ||
      /^[.=+@-]|[\\/:*?"<>|]|\.$/.test(check) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(check)) return;
  return value;
}

export function useNamePrefixes(l: (en: string, zh: string) => string) {
  const { samplePrefix, specimenPrefix } = useContext(PrefixContext);
  return {
    sample: samplePrefix ?? l("Sample", "样本"),
    specimen: specimenPrefix ?? l("Specimen", "标本"),
  };
}
