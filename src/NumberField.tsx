import { useState, type InputHTMLAttributes } from "react";
import { formatFieldValue } from "./display-number";
import "./styles/NumberField.css";

type NumberFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  peer?: string;
  precision?: number;
};

/**
 * Never feed a rounded display value into a numeric edit, validation, clipboard
 * or form submission. The native input keeps its original value even on blur.
 */
export default function NumberField({ peer, precision, title, ...props }: NumberFieldProps) {
  const [uncontrolled, setUncontrolled] = useState(props.defaultValue);
  const raw = String(props.value ?? uncontrolled ?? "");
  const text = formatFieldValue(raw, peer, precision);
  const compact = text !== raw;
  return (
    <span className="ff-number" data-compact={compact || undefined}>
      <input
        type={props.inputMode === "decimal" ? "text" : "number"}
        title={title ?? (compact ? raw : undefined)}
        {...props}
        onBlur={(event) => {
          props.onBlur?.(event);
          if (props.value === undefined) setUncontrolled(event.currentTarget.value);
        }}
      />
      {compact && <span className="ff-number-display" aria-hidden="true">{text}</span>}
    </span>
  );
}
