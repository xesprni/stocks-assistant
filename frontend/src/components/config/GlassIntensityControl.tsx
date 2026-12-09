import { useId } from "react";
import { Glass, Slider } from "glisse";
import { i18n, type AppLanguage } from "@/i18n";
import { GLASS_INTENSITY_STEP } from "@/lib/glass-appearance";

import "./glass-intensity.css";

type Props = {
  language: AppLanguage;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
};

export function GlassIntensityControl({ language, value, disabled, onChange }: Props) {
  const copy = i18n[language].config;
  const id = useId();
  return (
    <div className="glass-intensity-row">
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-3">
          <label className="text-sm font-medium" htmlFor={id}>{copy.glassIntensity}</label>
          <span aria-hidden="true" className="glass-intensity-value">{value}%</span>
        </div>
        <p className="mt-1 text-xs leading-5 text-muted-foreground" id={id + "-hint"}>{copy.glassIntensityHint}</p>
        <Slider
          aria-describedby={id + "-hint"}
          aria-valuetext={value + "%"}
          className="glass-intensity-slider"
          disabled={disabled}
          id={id}
          min={0}
          max={100}
          step={GLASS_INTENSITY_STEP}
          value={value}
          onValueChange={onChange}
        />
      </div>
      <div aria-hidden="true" className="glass-scale-sample">
        <div className="glass-scale-marks" data-glisse-backdrop="">
          {Array.from({ length: 23 }, (_, index) => <i key={index} />)}
        </div>
        <Glass className="glass-scale-lens" />
      </div>
    </div>
  );
}
