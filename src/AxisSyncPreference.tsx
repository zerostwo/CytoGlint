import { useI18n } from './i18n';

export default function AxisSyncPreference({checked, disabled, onChange, referenceOnly}: {
  referenceOnly?: boolean;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const {t,locale} = useI18n();
  const zh=locale==="zh-CN";
  const label=referenceOnly ? (zh?"跨群体复用参考轴":"Reuse axes across populations") : t("spectrum.reuseAxes");
  const help=referenceOnly ? (zh?"新图或切换参数时，允许复用本样本其他群体的参考轴":"Use axis references from other populations when creating plots or switching channels") : t("spectrum.reuseAxesHelp");
  return <label className="axis-sync-preference" title={help}>
    <input type="checkbox" disabled={disabled} checked={checked}
      onChange={event => onChange(event.target.checked)}/>
    {label}
  </label>;
}
