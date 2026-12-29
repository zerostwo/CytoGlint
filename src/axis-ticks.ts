import type {AxisTick, Transform} from './types';
import {logicleScale} from './axis-preview.ts';

// Superscript glyphs work in canvas, SVG and plain text, including exported plots.
function powerOfTen(exponent:number, precision=0):string {
  const raw = Math.abs(exponent).toFixed(precision);
  const text = precision ? raw.replace(/\.?0+$/, "") : raw;
  const digits = text.replace(".", "·").replace(/\d/g, n=>'⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(n)]);
  return '10'+(exponent<0 && text!=="0"?'⁻':'')+digits;
}

/** Never round a nonzero value to zero. Increase precision for close neighbors. */
export function formatAxisTick(value:number, precision=3, logarithmic=false):string {
  if (!Number.isFinite(value)) return '';
  if (value === 0) return '0';
  const digits = Math.max(1, Math.min(17, precision));
  if (logarithmic) return (value<0 ? "-" : "") + powerOfTen(Math.log10(Math.abs(value)), digits);
  const rounded = Number(value.toPrecision(digits));
  const magnitude = Math.abs(rounded);
  if (magnitude < 1e3 && magnitude >= 1e-3) return String(rounded);
  const [coefficient, exponent] = (Number.isFinite(rounded)
    ? rounded.toExponential() : value.toExponential(digits-1)).split('e');
  const prefix = coefficient==='1' ? '' : coefficient==='-1' ? '-' : coefficient+'×';
  return prefix + powerOfTen(Number(exponent));
}

/** The multiplier is always derived from measurement units, never transformed coordinates. */
export function axisMultiplier(bounds:readonly [number,number], shared:boolean) {
  const max = Math.max(Math.abs(bounds[0]),Math.abs(bounds[1]));
  const exponent = shared && Number.isFinite(max) && (max>=1e3 || (max>0 && max<1e-3))
    ? Number(max.toExponential().split('e')[1]) : 0;
  const factor = 10**exponent;
  return factor && exponent
    ? {factor, caption:'('+powerOfTen(exponent)+')'}
    : {factor:1, caption:''};
}

/** Raw imports can use Asinh even on FSC/SSC. Scale only the tick values,
 * leaving their nonlinear positions, limits and gate coordinates untouched. */
export function plotAxisMultiplier(bounds:readonly [number,number], transform:Transform) {
  if (transform.type==="asinh") {
    const {inverse}=nonlinearScale(transform);
    // Round off inversion noise at exact decade boundaries for the unit
    // choice only (sinh(asinh(1000/150))*150 can be 999.9999999999998).
    const raw=(p:number)=>Number(inverse(p).toPrecision(14));
    return axisMultiplier([raw(bounds[0]), raw(bounds[1])], true);
  }
  return axisMultiplier(bounds, transform.type==="linear");
}

/** Repeated stain names can end with the detector and parameter number.
 * Keep that identifier together, including the post-gain star. */
export function axisIdentitySuffix(title: string) {
  return /(?: · [AHW])?(?: \([^()\r\n]{1,48}\)(?: #\d+)?| #\d+)\*?$/u.exec(title)?.[0] ??
    / · [AHW]\*?$/u.exec(title)?.[0] ?? "";
}

/** A shared exponent belongs to the numbers, even if the axis title is hidden.
 * Shorten the name first. Keep the multiplier visible in narrow vector exports. */
export function axisCaptionText(
  title: string, multiplier: string, width: number, measure: (s: string) => number,
) {
  const full = [title, multiplier].filter(Boolean).join(" ");
  if (!title || measure(full) <= width) return full;
  const unit = multiplier ? " " + multiplier : "";
  if (measure("…" + unit) > width) return multiplier;
  // Do not spend the last available space on "Linear" at the expense of the marker.
  const name = multiplier ? title.replace(/ \/ (?:Linear|线性)$/u, "").trimEnd() : title;
  if (name !== title && measure(name + unit) <= width) return name + unit;
  const chars = Array.from(name);
  const id = axisIdentitySuffix(name);
  const scale = / \/ [^/\r\n]{1,24}$/u.exec(name)?.[0];
  // A truncated numeric identifier can become a *different* marker (CD45 → CD4).
  // Try complete channel / stain fields before chopping inside a field.
  const stem = name.slice(0, name.length - (id || scale || "").length);
  const fields = stem.split(" · ");
  const technical = /^\S+[-_][AHW]\*?$/iu.test(fields[0]);
  const count = technical ? 2 : 1;
  if (fields.length > count) {
    const first = fields.slice(0, count).join(" · ");
    const end = (id || scale || "");
    // Omit a repeated pulse suffix only when the detector spells it out.
    const shortEnd = end.replace(/^ · ([AHW]) (?=\([^()]+[-_]\1\))/, "");
    const compact = first.replaceAll(" · ", "·");
    const detector = shortEnd.replace(/^\(([^()]+)\)/u, "$1");
    for (const text of [
      first + "…" + end + unit,
      compact + "…" + shortEnd + unit,
      compact + "…" + shortEnd + multiplier,
      compact + "…" + detector + unit,
      compact + "…" + detector + multiplier,
    ]) if (measure(text) <= width) return text;
  }
  let start = chars.length - Math.min(14, Math.floor(chars.length / 2));
  if (/[\p{L}\d]/u.test(chars[start - 1] ?? "")) {
    while (start < chars.length && /[\p{L}\d]/u.test(chars[start])) start++;
  }
  const tail = id || scale || (name === title ? chars.slice(start).join("").trimStart() : "");
  const reserve = !!tail && (id || chars.length > 14) &&
    measure(chars.slice(0, 6).join("") + "…" + tail + unit) <= width;
  // Prefer the detector over an abbreviated common name on very small plots.
  if (!reserve && (id.includes("(") || id.includes("#"))) {
    const detector = id.replace(/^ · [AHW] /, "").trim();
    if (measure(detector + unit) <= width) return detector + unit;
  }
  const suffix = "…" + (reserve ? tail : "") + unit;
  let lo = 0, hi = chars.length - (reserve ? Array.from(tail).length : 0);
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (measure(chars.slice(0, mid).join("") + suffix) <= width) lo = mid;
    else hi = mid;
  }
  let prefix = chars.slice(0, lo).join("").trimEnd();
  if (/\d/u.test(chars[lo] ?? "") && /[\p{L}\d]$/u.test(prefix))
    prefix = prefix.replace(/[\p{L}\d]+$/u, "").trimEnd();
  return prefix.replace(/ ·$/u, "") + suffix;
}

/** During a drag the worker's ticks cover only the original viewport.
 * Mirror plot_axis_ticks.rs for linear axes, where display and raw units
 * coincide. Nonlinear preview positions are generated below.
 */
export function linearPreviewTicks(lo:number, hi:number, count:3|5):AxisTick[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return [];
  const marks = new Map<number, boolean>([[lo,true],[hi,true]]);
  const quotient = (hi-lo)/count;
  const power = 10**Math.trunc(Math.log10(quotient));
  const m = Math.trunc(quotient/power + 0.6);
  const interval = Math.max(1, ([3,7,9].includes(m) ? m+1 : m)*power);
  if (Number.isFinite(interval)) {
    for (const step of [interval,interval/5]) {
      const first = Math.floor(lo/step)*step;
      for (let i=1; i<=2048; i++) {
        const value = first+i*step;
        if (!Number.isFinite(value) || value>hi) break;
        if (value>=lo && !marks.has(value)) marks.set(value, step===interval);
      }
    }
  }
  return Array.from(marks, ([value,major])=>({value,position:value,major})).sort((a,b)=>a.position-b.position);
}

/** All overlay styles use one continuous axis (NovoExpress guide p. 202).
 * Only the drawing coordinates include the vertical offsets. Using that
 * expanded domain for the numbers would change counts with layer count. */
export function overlayHistogramTicks({ peak, factor }: { peak: number; factor: number }): AxisTick[] {
  return linearPreviewTicks(0, peak, 5).map(t => ({ ...t, position: t.position * factor }));
}

function nonlinearScale(transform:Exclude<Transform,{type:"linear"}>) {
  return transform.type==='logicle' ? logicleScale(transform)
    : transform.type==='asinh' ? {forward:(v:number)=>Math.asinh(v/transform.cofactor), inverse:(x:number)=>Math.sinh(x)*transform.cofactor}
    : {forward:Math.log10,inverse:(x:number)=>10**x};
}

/** Tooltip values are in raw units even if the title contains a shared
 * multiplier. Keep nearby limits distinct without showing engine precision. */
export function axisLimitText(transform:Transform, bounds:readonly [number,number], histogramCount=false) {
  const raw = histogramCount || transform.type==='linear'
    ? bounds : bounds.map(nonlinearScale(transform).inverse);
  let precision=4;
  const labels=()=>raw.map(n=>formatAxisTick(n,precision));
  let text=labels();
  while (precision<17 && raw[0]!==raw[1] && text[0]===text[1]) {
    precision++;
    text=labels();
  }
  return text;
}

/** A linear grid of raw 1/2/5 multiples works around zero and when zoomed in.
 * On wide Asinh views the first interval can occupy most of the plot, so
 * include raw decades down to the cofactor on either side of zero. */
function asinhTicks(cofactor:number, lo:number, hi:number, min:number, max:number, count:3|5):AxisTick[] {
  const marks=new Map<number,AxisTick>();
  const add=(value:number)=>{
    const p=Math.asinh(value/cofactor);
    if (!Number.isFinite(p)) return;
    // Forward transforms can differ by a few ulps between WASM and JS.
    const tolerance=Math.min(4*Number.EPSILON*Math.abs(p),(hi-lo)*1e-10);
    if (p<lo-tolerance || p>hi+tolerance) return;
    const position=Math.max(lo,Math.min(hi,p));
    marks.set(position,{value,position,major:true});
  };
  const target=Number.isFinite(max-min) ? (max-min)/count : max/count-min/count;
  const exponent=Math.floor(Math.log10(target));
  const unit=10**exponent;
  const ratio=target/unit;
  // Round to the nearest step. Even the compact range covers at least two
  // intervals, including when a pan crops both ends of the grid.
  const multiple=ratio<1.5 ? 1 : ratio<3.5 ? 2 : ratio<7.5 ? 5 : 10;
  const step=multiple*unit;
  if (Number.isFinite(step) && step>0) {
    const first=Math.floor(min/step);
    // Build each decimal independently, avoiding e.g. 3 * 0.1 = 0.300…04.
    for(let i=0;i<=count*2+2;i++) add(Number(`${(first+i)*multiple}e${exponent}`));
  }
  if (min<=0 && max>=0) add(0);
  const decadesPerTick=(hi-lo)/(count*Math.LN10);
  const stride=Math.max(1,Math.floor(decadesPerTick));
  const first=Math.max(cofactor,min,-max);
  const last=Math.min(step,Math.max(Math.abs(min),Math.abs(max)));
  for(let n=Math.floor(Math.log10(last));n>=Math.floor(Math.log10(first));n-=stride) {
    for(const m of decadesPerTick<=.5 ? [1,2,5] : [1]) {
      const value=Number(`${m}e${n}`);
      if (value>last) break;
      add(value);
      add(-value);
    }
  }
  // If the domain is at floating-point resolution there may be no interior
  // grid. Preserve the distinct actual limits rather than inventing values.
  if (marks.size<2) return [{value:min,position:lo,major:true},{value:max,position:hi,major:true}];
  return Array.from(marks.values()).sort((a,b)=>a.position-b.position);
}

/** Nonlinear tick positions are display values. Labels stay in raw units. */
export function previewAxisTicks(
  transform:Transform, lo:number, hi:number, count:3|5, histogramCount=false,
):AxisTick[] {
  if (transform.type==='linear' || histogramCount) return linearPreviewTicks(lo,hi,count);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi<=lo) return [];
  const scale=nonlinearScale(transform);
  const min=scale.inverse(lo),max=scale.inverse(hi);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min>=max || (transform.type==='log10' && min<=0)) return [];
  if (transform.type==='asinh') return asinhTicks(transform.cofactor,lo,hi,min,max,count);
  const marks=new Map<number,AxisTick>();
  const add=(value:number, position:number, major=true)=>{
    if (!Number.isFinite(position) || !Number.isFinite(value) || position<lo || position>hi) return;
    if (!marks.has(position) || (major && !marks.get(position)?.major)) marks.set(position,{value,position,major});
  };
  add(min,lo);
  add(max,hi);
  const units=transform.type==='logicle' ? transform.m+transform.a : 1;
  const offset=transform.type==='logicle' ? transform.a : 0;
  const start=lo*units-offset, end=hi*units-offset;
  if (end-start>=1) {
    const first=min===0 ? 0 : min>0 ? Math.floor(Math.log10(min)) : -Math.ceil(Math.log10(-min));
    for(let i=0;i<2048;i++) {
      const exponent=first+i;
      const value=min<=0 && exponent<0 ? -(10**-exponent) : 10**exponent;
      if (!Number.isFinite(value) || value>max || value>2147483647) break;
      if(value>=min) add(value,scale.forward(value));
    }
    const bases=Array.from(marks.values(),tick=>tick.value);
    if (min<0 && max>0) bases.push(0);
    bases.sort((a,b)=>a-b);
    for(let i=1;i<bases.length;i++) {
      const base=i===1 ? bases[1]/10 : bases[i-1];
      for(let n=1;n<=9;n++) {
        const value=base*n;
        if(value>=min && value<=max) add(value,scale.forward(value),false);
      }
    }
    for(let value=-10;value<=1;value++) if(value>min && value<max) add(value,scale.forward(value),false);
  } else {
    const step=end-start>=0.2 ? 0.2 : 0.05;
    const first=Math.floor(start/step)*step;
    for(let i=1;i<=2048;i++) {
      const view=first+i*step;
      if (view>end) break;
      const p=(view+offset)/units;
      add(scale.inverse(p),p);
    }
  }
  if (min<0 && max>0) add(0,scale.forward(0));
  return Array.from(marks.values()).sort((a,b)=>a.position-b.position);
}

/** Legacy payloads can be labeled only when their coordinates are already raw. */
export function axisTicksForPlot(ticks:AxisTick[]|undefined, transform:Transform,
  bounds:readonly [number,number], histogramCount=false, count:3|5=5):AxisTick[] {
  // The engine's Asinh candidates are evenly spaced in transformed space.
  // Use the same measurement grid at rest, during drags and in exports.
  if (ticks?.length && !histogramCount && transform.type==='asinh')
    return previewAxisTicks(transform,...bounds,count);
  if (ticks !== undefined) return ticks;
  if (!histogramCount && transform.type !== 'linear') return [];
  if (!bounds.every(Number.isFinite) || bounds[1] <= bounds[0]) return [];
  return Array.from({length:6}, (_,i) => {
    // Weighted interpolation avoids overflow of (max - min).
    const value = bounds[0] * (1-i/5) + bounds[1] * (i/5);
    return {value,position:value,major:true};
  });
}

export interface AxisTickLabel {tick:AxisTick;pixel:number;label:string;start:number;end:number;rotated?:boolean}
export interface TickLayout {
  ticks:AxisTick[];
  bounds:readonly [number,number];
  /** Internal canvas coordinates; descending for the vertical axis. */
  pixels:readonly [number,number];
  scale:number;
  vertical?:boolean;
  /** Available label interval in internal canvas coordinates. */
  extent:readonly [number,number];
  measure:(text:string)=>{width:number;height:number};
  /** Label clearance in final CSS pixels, independent of thumbnail scaling. */
  gap?:number;
  /** Display-only divisor printed alongside the axis title. */
  factor?:number;
  logarithmic?:boolean;
  /** Asinh candidates are already on a raw grid, including aligned limits. */
  asinh?:boolean;
  percent?:boolean;
  /** Engine adds the exact limits as ticks, often just beside a regular tick. */
  sourceBounds?:readonly [number,number];
  /** Width available in the vertical axis gutter. */
  maxWidth?:number;
}

/** Finite endpoints can have an overflowing difference; normalize before dividing. */
export function axisTickPixel(position:number,bounds:readonly [number,number],pixels:readonly [number,number]):number {
  const span=bounds[1]-bounds[0];
  const fraction=Number.isFinite(span) ? (position-bounds[0])/span
    : (position/2-bounds[0]/2)/(bounds[1]/2-bounds[0]/2);
  return pixels[0]+fraction*(pixels[1]-pixels[0]);
}

function priority(value:number):number {
  if (value === 0) return 3;
  const exponent = Math.log10(Math.abs(value));
  return Math.abs(exponent - Math.round(exponent)) < 1e-10 ? 2 : 1;
}

/** Reserve the labels for the regular grid when it covers the visible range.
 * Keep the exact limits in sparse or tightly zoomed views. */
function gridLabels(ticks:AxisTick[], options:TickLayout):AxisTick[] {
  const source = options.sourceBounds;
  if (options.asinh || !source || ticks.length<3) return ticks;
  const interior = ticks.filter(t=>t.position>source[0] && t.position<source[1]);
  const step = interior.length>=2 ? interior[1].value - interior[0].value : 0;
  const regular = ticks.filter(t=>{
    if (t.position!==source[0] && t.position!==source[1]) return true;
    if (t.value===0) return true;
    if (options.logarithmic) return priority(t.value)===2;
    if (!step) return false;
    const multiple = (t.value-interior[0].value)/step;
    return Math.abs(multiple-Math.round(multiple))<1e-8;
  });
  if (regular.length<2) return ticks;
  const pixels = regular.map(t=>axisTickPixel(t.position,options.bounds,[0,1]));
  return Math.max(...pixels)-Math.min(...pixels)>=0.25 ? regular : ticks;
}

/** Layout labels only: callers retain every valid tick for grid/tick rendering. */
export function layoutAxisTickLabels(options:TickLayout):AxisTickLabel[] {
  const {bounds,pixels,scale,extent,measure,vertical=false,gap=6} = options;
  if (!(scale > 0) || !Number.isFinite(scale) || bounds[1] <= bounds[0]) return [];
  const ticks = gridLabels(options.ticks.filter(tick => tick.major && Number.isFinite(tick.value)
    && Number.isFinite(tick.position) && tick.position >= bounds[0] && tick.position <= bounds[1]), options);
  // Use the same precision for neighboring labels, increasing only if necessary.
  const format = (value:number, digits:number) => {
    const factor=options.factor ?? 1;
    const scaled=value/factor;
    // A shared unit also applies to small ticks close to zero. Do not
    // introduce another multiplier there or print zero on underflow.
    if (value!==0 && scaled===0) return "";
    const text=factor===1
      ? formatAxisTick(value, digits, options.logarithmic)
      : String(Number(scaled.toPrecision(digits))).replace(/^(-?)(\d)\.?(\d*)e-(\d+)$/,
        (_, sign, first, rest, places) => sign + "0." + "0".repeat(Number(places)-1) + first + rest);
    return text + (options.percent ? "%" : "");
  };
  let precision = options.asinh ? 14 : 3;
  for (; precision < 17; precision++) {
    const seen = new Map<string,AxisTick>();
    let collision = false;
    for (const tick of ticks) {
      const label = format(tick.value, precision);
      const other = seen.get(label);
      // A viewport limit and its inverse-transformed decade may differ by
      // roundoff, yet occupy one pixel. They cannot become separate labels.
      if (other && other.value!==tick.value &&
          Math.abs(axisTickPixel(other.position,bounds,pixels)-axisTickPixel(tick.position,bounds,pixels))*scale>=.5) {
        collision=true;
        break;
      }
      if (!other) seen.set(label,tick);
    }
    if (!collision) break;
  }
  const candidates = ticks.map(tick => {
    const pixel = axisTickPixel(tick.position,bounds,pixels);
    let label = format(tick.value,precision);
    if (!label) return null;
    const maxWidth = options.maxWidth ?? Infinity;
    if (Number.isFinite(maxWidth) && precision===3 && measure(label).width>maxWidth) {
      const short = format(tick.value,2);
      if (!ticks.some(t=>t.value!==tick.value && format(t.value,2)===short)) label=short;
    }
    const metric=measure(label);
    if (metric.width>maxWidth) return null;
    const half = (vertical ? metric.height : metric.width)/2;
    // At the right edge, align long labels inward without moving the tick.
    const anchor = vertical ? pixel : Math.max(extent[0]+half,Math.min(extent[1]-half,pixel));
    return {tick,pixel:anchor,label,start:(anchor-half)*scale,end:(anchor+half)*scale};
  }).filter((item):item is AxisTickLabel => !!item && Number.isFinite(item.pixel) && item.start >= extent[0]*scale
    && item.end <= extent[1]*scale)
    .sort((a,b) => (b.tick.position === bounds[1] ? 4 : priority(b.tick.value))
      -(a.tick.position === bounds[1] ? 4 : priority(a.tick.value)) || a.pixel-b.pixel);
  const selected:AxisTickLabel[]=[];
  for (const candidate of candidates) {
    if (selected.some(item => candidate.start < item.end+gap && candidate.end > item.start-gap)) continue;
    selected.push(candidate);
  }
  if (vertical && selected.length<2 && ticks.length>selected.length && options.maxWidth) {
    // A very narrow zoom can require more significant digits than fit beside Y.
    // Lay those labels along the axis instead of dropping every value.
    const along=layoutAxisTickLabels({...options,vertical:false,maxWidth:undefined,
      extent:[extent[0]+1,extent[1]-7]});
    if (along.length>selected.length) return along.map(item=>({...item,rotated:true}));
  }
  return selected.sort((a,b)=>a.pixel-b.pixel);
}
