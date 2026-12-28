import type { Sample } from "./types";
import { isGeometricGate } from "./types";

export function hasPolygon(sample: Sample) {
  return sample.gates.some(
    (g) =>
      isGeometricGate(g) &&
      g.shape.type === "polygon" &&
      g.polygon_rule !== "ncf_grid_v1",
  );
}

type Props = {
  limited?: boolean;
  zh: boolean;
  disabled: boolean;
  closed: boolean;
  change: (value: boolean) => void;
  helpers: string[] | number;
};

export function GateBoundaryMode({
  zh,
  disabled,
  closed,
  change,
  helpers,
  limited,
}: Props) {
  const count = typeof helpers === "number" ? helpers : helpers.length;
  return (
    <div className="ga-boundary">
      <label>
        {zh ? "多边形" : "Polygons"}
        <select
          value={closed ? "closed" : "outline"}
          disabled={disabled}
          onChange={(e) => change(e.target.value === "closed")}
        >
          <option value="closed">{zh ? "包含边界" : "Include edges"}</option>
          <option value="outline">
            {zh ? "原始轮廓" : "Original outlines"}
          </option>
        </select>
      </label>
      {!!count && (
        <span
          title={typeof helpers === "number" ? undefined : helpers.join(", ")}
          className="ga-helpers"
        >
          {zh ? count + " 个辅助门" : count + " helper gates"}
        </span>
      )}
      {limited && (
        <small role="status">
          {zh
            ? "复杂轮廓，请核对交点与顶点处的事件"
            : "Complex contour. Check events at turns and crossings."}
        </small>
      )}
      {!closed && (
        <small>
          {zh ? "边界由读取软件判定" : "Reader determines edge inclusion"}
        </small>
      )}
    </div>
  );
}
