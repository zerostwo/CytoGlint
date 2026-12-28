import type { Sample } from "./types";
import type { SampleDetail, Label } from "./sample-details";
import { parameterGain } from "./ordinary-gain-check.ts";

export type InstrumentPage = "status" | "device";
export type InstrumentView = { page: InstrumentPage; pinned?: string };
export type Reading = { label: string; value?: string | number; field?: string };
export type Group = { title: string; rows: Reading[] };

type Capture = {
  kind?: string; instrument_path?: string;
  acquisition?: {
    instrument_source?: { kind?: string; fields?: {keyword?:string;state?:string;value?:number}[] };
    instrument?: { lasers?: {id?:number; power?:number}[] };
  };
};

// Read the selected acquisition only. Project aliases, editable keywords,
// current compensation and post-gain settings cannot supply instrument data.
export function instrumentGroups(sample: Sample, record: SampleDetail, page: InstrumentPage, l: Label): Group[] {
  if (record.sample_id !== sample.id) throw Error("Sample identity changed");
  const values = new Map<string, string | undefined>();
  for (const [name, raw] of Object.entries(record.keywords)) {
    const key = name.toUpperCase();
    values.set(key, values.has(key) || typeof raw !== "string" || !raw.trim() ? undefined : raw.trim());
  }
  function fromFile(label: string, field: string): Reading {
    return { label, value: values.get(field), field };
  }
  if (page === "device") return [
    { title: l("Instrument", "仪器"), rows: [
      fromFile(l("Cytometer", "流式细胞仪"), "$CYT"),
      fromFile(l("Serial number", "序列号"), "$CYTSN"),
      fromFile(l("Optical configuration", "光路配置"), "OPTICAL_CONFIGURATION"),
      fromFile(l("Acquisition software", "采集软件"), "$ACQSOFT"),
      fromFile(l("System", "系统"), "$SYS"),
    ] },
    { title: l("Acquisition record", "采集记录"), rows: [
      fromFile(l("File", "源文件"), "$FIL"),
      fromFile(l("Date", "日期"), "$DATE"),
      fromFile(l("Start", "开始"), "$BTIM"),
      fromFile(l("End", "结束"), "$ETIM"),
      fromFile(l("Operator", "操作员"), "$OP"),
    ] },
  ];

  const detectors = new Map<string, Reading>(), amplifiers: Reading[] = [], voltages: Reading[] = [];
  const gain = parameterGain(sample, record);
  for (const c of sample.original_channels) {
    const g = gain(c.name);
    if (g.detector && g.gain !== undefined)
      detectors.set(g.detector, { label: g.detector, value: g.gain });
    if (g.amplifier !== undefined) amplifiers.push({ label: c.name, value: g.amplifier, field: "$PnG" });
    if (g.voltage !== undefined && g.voltage >= 0) voltages.push({ label: c.name, value: g.voltage, field: "$PnV" });
  }
  const acq = sample.native_acquisition;
  const origin = acq?.provenance as Capture | undefined;
  const snapshot = origin?.kind === "fcs_native_acquisition_v1" ? origin.acquisition : undefined;
  const legacy = snapshot?.instrument_source;
  const slots = (kind:"Laser"|"PMT", count:number) => {
    const readings:Reading[]=[];
    if (legacy?.kind !== "legacy_scalar_status" || !Array.isArray(legacy.fields)) return readings;
    for (let n=1;n<=count;n++) {
      const key = "NCStatus"+kind+n;
      const rows = legacy.fields.filter(row=>row?.keyword===key);
      const value = rows[0]?.value;
      if(rows.length===1 && rows[0].state==="finite" && typeof value==="number" && Number.isFinite(value) && value>=0)
        readings.push({label:kind+" "+n,value,field:"#"+key});
    }
    return readings;
  };
  const lasers=slots("Laser",4), pmts=slots("PMT",6);
  const recorded = snapshot?.instrument?.lasers;
  if (origin?.instrument_path === "decoded_native_snapshot" && Array.isArray(recorded)) {
    for (const { id, power } of recorded) {
      if (typeof id!=="number" || !Number.isSafeInteger(id) || id<0 || typeof power!=="number" || !Number.isFinite(power) || power<0) continue;
      lasers.push({label:"Laser ID "+id,value:power});
    }
  }
  // Calibration settings, including effective defaults, are distinct from
  // measured slot readings. Only list decoded values and never infer a ratio.
  const settings:Reading[]=[];
  if(acq?.laser_powers?.status==="decoded") {
    for(const [label,value] of Object.entries(acq.laser_powers.value)) {
      if (Number.isFinite(value) && value>=0) settings.push({label,value});
    }
  }
  const result: Group[] = [
    { title:l("Fluid status","液路状态"), rows: [] },
    { title:l("Photodetector gain","探测器增益"), rows: [...detectors.values()] },
    { title:l("Laser power (mW)","激光功率 (mW)"), rows: lasers },
  ];
  if (settings.length) result.push({ title:l("Calibration (mW)","校准设置 (mW)"), rows: settings });
  if (pmts.length) result.push({ title:l("PMT voltage (V)","光电倍增管电压 (V)"), rows:pmts });
  if (amplifiers.length) result.push({ title:l("Amplifier gain · $PnG","放大器增益 · $PnG"), rows:amplifiers });
  if (voltages.length) result.push({ title:l("Voltage (V) · $PnV","电压 (V) · $PnV"), rows:voltages });
  return result;
}
