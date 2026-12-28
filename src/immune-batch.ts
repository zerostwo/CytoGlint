import type { Acquisition } from "./ncf-data";
import type { Channel, Sample } from "./types";
import {
  available,
  tumorKeys,
  tumorPanel,
  type PopulationInput,
  type PopulationReport,
} from "./populations.ts";

export type ImmuneSettings = {
  k: number;
  floor?: number;
  detectors?: Record<string, Channel>;
};
export type ImmuneTarget = {
  id: string;
  group: string;
  name: string;
  well: string;
  events: number;
  tube?: Acquisition;
};
export type ImmuneStart = {
  settings: ImmuneSettings;
  ids: string[];
  session: object;
};

export function immuneSettings(
  sample: Sample,
  input: PopulationInput,
): ImmuneSettings {
  return {
    k: input.tumor!,
    floor: input.cuts["FSC-A"],
    detectors: Object.fromEntries(
      tumorKeys.map((key) => [key, sample.channels[input.channels[key]]]),
    ),
  };
}

// Bind an explicit assignment by detector AND stain. Never reuse offsets,
// fitted boundaries or population masks from the source acquisition.
export function immuneInput(
  sample: Sample,
  settings: ImmuneSettings,
  zh: boolean,
): PopulationInput {
  const { detectors, k, floor } = settings;
  const channels = tumorPanel(sample, sample.channels);
  for (const key of tumorKeys) {
    if (detectors) {
      const detector = detectors[key];
      const hits = sample.channels.flatMap((c, i) =>
        available(sample, i) &&
        c.name === detector.name &&
        c.label === detector.label
          ? [i]
          : [],
      );
      if (hits.length === 1) channels[key] = hits[0];
      else delete channels[key];
    }
    if (channels[key] == null)
      throw Error(
        key +
          (zh
            ? " 通道缺失或不匹配，请单独核对"
            : " missing or ambiguous. Check separately."),
      );
  }
  if (new Set(Object.values(channels)).size !== 4)
    throw Error(zh ? "通道重复" : "Duplicate channels");
  if (sample.events < 4000)
    throw Error(
      zh
        ? "采集质控需要至少 4,000 个事件"
        : "QC requires at least 4,000 events",
    );
  return {
    sample_id: sample.id,
    scatter: false,
    parent: null,
    channels,
    tumor: k,
    cuts: floor == null ? {} : { "FSC-A": floor },
  };
}

export function checkedScreen(
  target: ImmuneTarget,
  input: PopulationInput,
  report: PopulationReport,
  zh: boolean,
) {
  if (
    report.method !== "flowforge-tumor-screen-v1" ||
    report.input.sample_id !== input.sample_id ||
    report.input.tumor !== input.tumor ||
    report.input.cuts["FSC-A"] !== input.cuts["FSC-A"] ||
    tumorKeys.some(
      (key) => report.input.channels[key] !== input.channels[key],
    ) ||
    !report.preview_token ||
    report.total !== target.events
  )
    throw Error(zh ? "样本或参数已变化" : "Sample or settings changed");
  if (report.rows.length !== 4 || !report.rows[3].count)
    throw Error(
      zh ? "未找到候选，请调整严格度" : "No candidates. Review stringency.",
    );
  let parent: string | null = null,
    count = report.total;
  for (const row of report.rows) {
    if (
      row.parent !== parent ||
      row.denominator !== count ||
      !Number.isSafeInteger(row.count) ||
      row.count <= 0 ||
      row.count > count
    )
      throw Error(zh ? "门层级或计数不匹配" : "Inconsistent gates or counts");
    parent = row.id;
    count = row.count;
  }
  return report;
}
