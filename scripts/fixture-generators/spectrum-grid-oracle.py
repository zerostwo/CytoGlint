#!/usr/bin/env python3
"""Independent analytic Spectrum grid oracle; never invokes FlowForge/WASM.

Decimal (80 digits) evaluates closed-form sinh/asinh at W=0, or the implicit
width root and reflected exponential curve at W>0 with forward bisection.
Binary64 grid arithmetic and binary32 rounding then follow the documented
display contract. This is a mathematical oracle, not vendor execution.
"""
import argparse
import bisect
from decimal import Decimal, localcontext
from functools import lru_cache
import hashlib
import json
import math
from pathlib import Path
import struct


def f32(value):
    return struct.unpack("!f", struct.pack("!f", value))[0]


def bits(value):
    return struct.unpack("!I", struct.pack("!f", value))[0]


def from_bits(value):
    return struct.unpack("!f", struct.pack("!I", value))[0]


def adjacent(value, upward):
    """Adjacent finite binary32 value, including correctly ordered negatives."""
    value = f32(value)
    if value == 0:
        return from_bits(1 if upward else 0x80000001)
    increment = 1 if (value > 0) == upward else -1
    return from_bits(bits(value) + increment)


def decimal_sinh(value):
    return (value.exp() - (-value).exp()) / 2


@lru_cache(maxsize=32)
def width_coefficients(t, m, w):
    """80-digit implicit width root (Rust also uses bisection for this root)."""
    with localcontext() as context:
        context.prec = 80
        alpha = Decimal(10).ln()
        width = Decimal.from_float(w)
        lo, hi = Decimal(0), alpha
        for _ in range(280):
            mid = (lo + hi) / 2
            residual = 2 * (mid / alpha).ln() + width * (alpha + mid)
            if residual > 0:
                hi = mid
            else:
                lo = mid
        beta = (lo + hi) / 2
        p2 = (alpha / beta) ** 2
        tail = Decimal.from_float(m) - width
        scale = Decimal.from_float(t) / ((alpha * tail).exp() - 1 - p2 * ((-beta * tail).exp() - 1))
        assert abs(2 * (beta / alpha).ln() + width * (alpha + beta)) < Decimal('1e-75')
        return alpha, beta, p2, scale


def width_inverse_decimal(source, t, m, w):
    alpha, beta, p2, scale = width_coefficients(t, m, w)
    delta = source - Decimal.from_float(w)
    magnitude = abs(delta)
    value = scale * ((alpha * magnitude).exp() - 1 - p2 * ((-beta * magnitude).exp() - 1))
    return value.copy_sign(delta)


def source_inverse(source, t, m, w=0.0):
    with localcontext() as context:
        context.prec = 80
        ln10 = Decimal(10).ln()
        if w != 0:
            return float(width_inverse_decimal(Decimal.from_float(source), t, m, w))
        numerator = decimal_sinh(Decimal.from_float(source) * ln10)
        denominator = decimal_sinh(Decimal.from_float(m) * ln10)
        return float(Decimal.from_float(t) * numerator / denominator)


def source_forward(raw, t, m, w=0.0):
    if raw == 0:
        return w
    with localcontext() as context:
        context.prec = 80
        ln10 = Decimal(10).ln()
        if w != 0:
            zero, target = Decimal.from_float(w), Decimal.from_float(abs(raw))
            lo, hi = Decimal(0), Decimal(1)
            while width_inverse_decimal(zero + hi, t, m, w) < target:
                hi *= 2
            for _ in range(280):
                mid = (lo + hi) / 2
                if width_inverse_decimal(zero + mid, t, m, w) < target:
                    lo = mid
                else:
                    hi = mid
            delta = (lo + hi) / 2
            return float(zero + (delta if raw > 0 else -delta))
        q = (Decimal.from_float(abs(raw))
             * decimal_sinh(Decimal.from_float(m) * ln10)
             / Decimal.from_float(t))
        magnitude = (q + (q * q + 1).sqrt()).ln() / ln10
        return math.copysign(float(magnitude), raw)


def density_bin(value, bounds, n):
    if value is None:
        return None
    index = math.trunc((value - bounds[0]) / (bounds[1] - bounds[0]) * (n - 1))
    return index if 0 <= index < n else None


def make_case(name, t=1000.0, m=3.0, a=0.0, bounds=(-1000.0, 1000.0), n=128,
              observed_bounds=None, probe_inputs=None, w=0.0):
    analytic_bounds = [source_forward(v, t, m, w) for v in bounds]
    lo, hi = analytic_bounds if observed_bounds is None else observed_bounds
    step = (hi - lo) / (n - 1)
    left, right = lo - 2 * step, hi + 2 * step
    length = math.ceil((right - left) / step) + 1
    thresholds, representatives, margins, threshold_coordinates = [], [], [], []
    for i in range(length):
        q = left + i * (hi - lo) / (n - 1) - step / 2
        threshold_coordinates.append(q)
        raw = source_inverse(q, t, m, w)
        threshold = f32(raw)
        thresholds.append(threshold)
        representatives.append(f32(q + (step / 2 + step / 3)))
        previous, following = adjacent(threshold, False), adjacent(threshold, True)
        # Distance to a binary32 rounding midpoint, measured in local ULPs.
        midpoint_distance = min(abs(raw - (previous + threshold) / 2),
                                abs(raw - (threshold + following) / 2))
        ulp = max(threshold - previous, following - threshold)
        margins.append(midpoint_distance / ulp)
    assert all(x < y for x, y in zip(thresholds, thresholds[1:])), name
    density_bounds = [f32(lo), f32(hi)]

    def locate(raw):
        if raw == 0:
            return None, f32(w), "zero_exception"
        if raw < thresholds[0] or raw > thresholds[-1]:
            return None, None, "outside_grid"
        i = bisect.bisect_right(thresholds, raw) - 1
        return i, representatives[i], "grid"

    inputs = [("positive_zero", 0.0), ("negative_zero", -0.0),
              ("positive_smallest_subnormal", from_bits(1)),
              ("negative_smallest_subnormal", from_bits(0x80000001)),
              ("axis_low", f32(bounds[0])), ("axis_high", f32(bounds[1]))]
    for i, threshold in enumerate(thresholds):
        inputs.extend([(f"threshold_{i}_below", adjacent(threshold, False)),
                       (f"threshold_{i}_exact", threshold),
                       (f"threshold_{i}_above", adjacent(threshold, True))])
    if probe_inputs is not None:
        inputs = probe_inputs
    probes, counts = [], [0] * n
    for label, raw in inputs:
        table_index, transformed, status = locate(raw)
        row = density_bin(transformed, density_bounds, n)
        if row is not None:
            counts[row] += 1
        probes.append({"label": label, "raw": raw, "raw_bits": bits(raw),
                       "table_index": table_index, "status": status,
                       "source_view": transformed,
                       "source_view_bits": None if transformed is None else bits(transformed),
                       "normalized_after_source_rounding": None if transformed is None
                       else (transformed + a) / (m + a), "density_bin": row})
    continuous = []
    for raw in [-1000.0, -50.0, -1.0, 0.0, 1.0, 50.0, 1000.0]:
        source = source_forward(raw, t, m, w)
        normalized = (source + a) / (m + a)
        continuous.append({"raw": raw, "source": source, "normalized": normalized,
                           "inverse_of_source": source_inverse(source, t, m, w),
                           "source_f32": f32(source),
                           "source_after_normalized_f32": (m + a) * f32(normalized) - a})
    assert sum(counts) == sum(p["density_bin"] is not None for p in probes)
    assert probes[0]["source_view"] == probes[1]["source_view"] == f32(w)
    if probe_inputs is None:
        assert probes[6]["status"] == probes[-1]["status"] == "outside_grid"
    assert any(c["source_f32"] != c["source_after_normalized_f32"] for c in continuous)
    for pair in continuous:
        assert math.isclose(pair["raw"], pair["inverse_of_source"], rel_tol=3e-14, abs_tol=1e-13)
    return {"name": name, "transform": {"type": "logicle", "t": t, "w": w, "m": m, "a": a},
            "raw_axis_bounds_post_gain": list(bounds), "bins": n,
            "continuous_source_bounds": [lo, hi], "density_source_bounds": density_bounds,
            "density_source_bound_bits": [bits(v) for v in density_bounds],
            "step": step, "table_size": length, "thresholds": thresholds,
            "threshold_source_coordinates": threshold_coordinates,
            "threshold_bits": [bits(v) for v in thresholds],
            "representatives": representatives,
            "representative_bits": [bits(v) for v in representatives],
            "minimum_threshold_rounding_margin_ulps": min(margins),
            "continuous_probes": continuous, "probes": probes, "counts": counts,
            "input_count": len(probes),
            "grid_finite_count": sum(p["source_view"] is not None for p in probes),
            "in_range_count": sum(counts)}


def condition_on_bounds(baseline, observed):
    """Validate forward accuracy separately; condition only the grid inputs.

    No actual threshold, representative, event result or count is accepted as
    input. All these quantities are independently recalculated from Decimal.
    """
    known = {c["name"] for c in baseline["cases"]}
    if set(observed) != known:
        raise ValueError("Observed bounds must provide each exact fixture case name once")
    result = {k: v for k, v in baseline.items() if k != "cases"}
    result["format"] = "flowforge_spectrum_grid_conditional_oracle_v1"
    result["method"] += "; grid conditioned on separately accuracy-checked observed source bounds"
    result["source_bound_absolute_tolerance"] = 2e-14
    result["cases"], result["boundary_sensitivity"] = [], []
    for original in baseline["cases"]:
        name = original["name"]
        bounds = observed[name]
        if (not isinstance(bounds, list) or len(bounds) != 2
                or not all(isinstance(v, (float, int)) and math.isfinite(v) for v in bounds)
                or bounds[0] >= bounds[1]):
            raise ValueError(f"Invalid observed bounds for {name}")
        errors = [abs(x - y) for x, y in zip(bounds, original["continuous_source_bounds"])]
        if max(errors) > result["source_bound_absolute_tolerance"]:
            raise ValueError(f"Observed continuous source bounds exceed independent tolerance: {name}: {errors}")
        tx = original["transform"]
        case = make_case(name, t=tx["t"], m=tx["m"], a=tx["a"], w=tx["w"],
                         bounds=original["raw_axis_bounds_post_gain"], n=original["bins"],
                         observed_bounds=bounds,
                         probe_inputs=[(p["label"], from_bits(p["raw_bits"])) for p in original["probes"]])
        result["cases"].append(case)
        changed = []
        for expected, conditional in zip(original["probes"], case["probes"]):
            keys = ["status", "source_view_bits", "density_bin"]
            if any(expected[k] != conditional[k] for k in keys):
                changed.append({"label": expected["label"], "raw_bits": expected["raw_bits"],
                                "analytic": {k: expected[k] for k in keys},
                                "conditional": {k: conditional[k] for k in keys}})
        result["boundary_sensitivity"].append({"case": name,
            "analytic_source_bounds": original["continuous_source_bounds"],
            "observed_source_bounds": bounds, "absolute_bound_errors": errors,
            "changed_probe_count": len(changed), "changed_probes": changed,
            "analytic_in_range_count": original["in_range_count"],
            "conditional_in_range_count": case["in_range_count"],
            "analytic_counts": original["counts"], "conditional_counts": case["counts"]})
    return result


def build():
    cases = [make_case("normalized_t1000_a0"),
             make_case("normalized_t1000_a1", a=1.0),
             make_case("vendor_source_t1000_mapped", t=999.999),
             make_case("zero_outside_positive_axis", bounds=(10.0, 1000.0)),
             make_case("asymmetric_axis_a1", a=1.0, bounds=(-50.0, 1000.0))]
    for key in ["threshold_bits", "representative_bits", "density_source_bound_bits", "counts"]:
        assert cases[0][key] == cases[1][key], key
    zero_outside = cases[3]
    assert zero_outside["thresholds"][0] > 0
    assert zero_outside["probes"][0]["status"] == "zero_exception"
    assert zero_outside["probes"][0]["density_bin"] is None
    # Independent analytic symmetry, not values read from the implementation.
    for source in [0.01, 0.5, 1.5, 3.0]:
        assert source_inverse(-source, 1000.0, 3.0) == -source_inverse(source, 1000.0, 3.0)
    a1 = cases[1]
    index = min(range(a1["table_size"]), key=lambda i: abs(a1["thresholds"][i]))
    source = a1["threshold_source_coordinates"][index]
    normalized_delta = (source + 1.0) / 4.0 - 1.0 / 4.0
    assert source != 0 and normalized_delta == 0
    return {"format": "flowforge_spectrum_grid_analytic_oracle_v1",
            "method": "80-digit Decimal W=0 sinh/asinh, then explicit binary64 arithmetic and binary32 casts",
            "runtime_observation": False,
            "vendor_sha256": "d0d620f502c060aac06adc7d08f28077742a9a6ada789bb372770505717de6da",
            "rea_metadata_evidence": "ev_66e9220e99e136197a93f8cb621e50978dd9029717f48e10c853cbbeabc24a0e",
            "script_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "formula": {"source_inverse": "T*sinh(s*ln(10))/sinh(M*ln(10))",
                        "source_forward": "asinh(raw*sinh(M*ln(10))/T)/ln(10)",
                        "normalized": "(source+A)/(M+A)",
                        "equivalent_vendor_T": "T/(1-10**(-2*M))"},
            "mapping_cancellation_example": {"case": a1["name"], "table_index": index,
                                             "source_coordinate": source,
                                             "expected_raw_f32": a1["thresholds"][index],
                                             "unstable_normalized_delta": normalized_delta},
            "checks": ["round_trip", "negative_reflection", "nonzero_a_source_invariance",
                       "float32_threshold_neighbors", "source_coordinate_cast_order",
                       "zero_before_grid_clipping", "separate_float32_density_bounds",
                       "full_probe_population_counts", "normalized_cancellation_exposure"], "cases": cases}


def build_general_width():
    cases = [make_case("default_width", t=262144., m=4.5, w=.5, bounds=(-10000.,262144.)),
             make_case("default_width_a1", t=262144., m=4.5, w=.5, a=1., bounds=(-10000.,262144.)),
             make_case("minimum_a", t=262144., m=4.5, w=.5, a=-.5, bounds=(-10000.,262144.)),
             make_case("wide_linear_region", t=1000., m=3., w=1., bounds=(-500.,1000.)),
             make_case("maximum_width", t=1000., m=3., w=1.5, bounds=(-1000.,1000.)),
             make_case("positive_axis_nonzero_zero", t=262144., m=4.5, w=.5, bounds=(1000.,262144.))]
    for key in ["threshold_bits", "representative_bits", "density_source_bound_bits", "counts"]:
        assert cases[0][key] == cases[1][key] == cases[2][key], key
    for t, m, w in [(262144.,4.5,.5),(1000.,3.,1.),(1000.,3.,1.5)]:
        assert source_forward(0.,t,m,w)==w
        assert source_inverse(w,t,m,w)==0
        assert source_inverse(m,t,m,w)==t
        for delta in [.125,.5,1.]:
            assert source_inverse(w-delta,t,m,w)==-source_inverse(w+delta,t,m,w)
    near_zero = []
    for t,m,w in [(1000.,3.,1e-12),(1000.,3.,1e-20),(1000.,3.,1e-24),(262144.,4.5,.5),(1000.,3.,1.5)]:
        for direction in [-math.inf,math.inf]:
            source = w
            for steps in [1,2]:
                source = math.nextafter(source,direction)
                raw = source_inverse(source,t,m,w)
                for dtype,value in [("f64",raw),("f32",f32(raw))]:
                    near_zero.append({"transform":{"type":"logicle","t":t,"m":m,"w":w,"a":0.},
                                      "steps":steps,"dtype":dtype,"raw":value,"source":source_forward(value,t,m,w)})
    wide_signal = [{"transform":{"type":"logicle","t":1000.,"m":3.,"w":.5,"a":0.},
                    "raw":sign*raw,"source":source_forward(sign*raw,1000.,3.,.5)}
                   for raw in [1e40,4.5164799202768336e66,1e80,1e120,1e180,1e250,1e300] for sign in [-1,1]]
    return {"format":"flowforge_spectrum_grid_general_width_oracle_v1",
            "method":"80-digit Decimal implicit width root, reflected biexponential and bisection inverse; explicit binary64 grid arithmetic and binary32 casts",
            "runtime_observation":False,
            "script_sha256":hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "formula":{"beta":"2*ln(beta/ln(10))+W*(ln(10)+beta)=0",
                       "source_inverse":"sign(s-W)*C*(expm1(ln(10)*abs(s-W))-(ln(10)/beta)^2*expm1(-beta*abs(s-W)))",
                       "normalization":"C chosen so raw(M)=T; A only shifts normalized coordinates"},
            "checks":["round_trip","reflected_branch","width_root_residual","nonzero_a_invariance","extreme_a","maximum_width","threshold_neighbors","zero_at_W","source_cast_order","full_population","near_zero_forward_ulp","wide_signal_forward"],
            "near_zero_probes":near_zero,"wide_signal_probes":wide_signal,"cases":cases}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--general-width", action="store_true")
    parser.add_argument("--observed-bounds", type=Path,
                        help="JSON mapping case name to two observed continuous source bounds; never alters the pure analytic fixture")
    args = parser.parse_args()
    stem = "spectrum-width" if args.general_width else "spectrum-grid"
    if args.observed_bounds:
        fixture_path = Path(__file__).resolve().parent.parent / f"fixtures/{stem}-oracle.json"
        fixture_bytes = fixture_path.read_bytes()
        baseline = json.loads(fixture_bytes)
        content = args.observed_bounds.read_bytes()
        result = condition_on_bounds(baseline, json.loads(content))
        result["script_sha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        result["analytic_fixture_sha256"] = hashlib.sha256(fixture_bytes).hexdigest()
        result["observed_bounds_sha256"] = hashlib.sha256(content).hexdigest()
    else:
        result = build_general_width() if args.general_width else build()
    output = args.output or Path(f"artifacts/validation/{stem}-conditional-oracle.json"
                                if args.observed_bounds else f"fixtures/{stem}-oracle.json")
    encoded = (json.dumps(result, indent=2, allow_nan=False) + "\n").encode()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(encoded)
    print(json.dumps({"output": str(output), "sha256": hashlib.sha256(encoded).hexdigest(),
                      "cases": len(result["cases"]), "checks": len(result["checks"]),
                      "probe_count": sum(c["input_count"] for c in result["cases"]),
                      "table_sizes": [c["table_size"] for c in result["cases"]]}, indent=2))


if __name__ == "__main__":
    main()
