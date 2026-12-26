"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { addDays, swissDay, weekdayKey } from "@/features/journey/model";
import type { OutingKind } from "@/features/walks/model";
import { formatDate } from "@/i18n/date";
import styles from "./outing-options.module.css";

const KINDS: OutingKind[] = ["walk", "hike"];

/** The first choice in both planners: what to do. Who comes along is asked separately. */
export function OutingKindChoice({ value, onChange }: { value: OutingKind; onChange: (kind: OutingKind) => void }) {
  const t = useTranslations();
  return <Choice legend={t("walks.kind.legend")} value={value} options={KINDS.map((kind) => ({ value: kind, label: t(`walks.kind.${kind}`) }))} onChange={onChange} />;
}

export function Choice<T extends string | number | undefined>({ legend, value, options, onChange, className = "", children }: {
  legend: string; value: T; options: { value: T; label: ReactNode; hint?: ReactNode }[]; onChange: (value: T) => void; className?: string; children?: ReactNode;
}) {
  return <fieldset className={`walk-options ${options.some(({ hint }) => hint) ? styles.hinted : ""} ${className}`}><legend>{legend}</legend><div>{options.map((option) =>
    <button type="button" key={option.value ?? "any"} aria-pressed={option.value === value} onClick={() => { if (option.value !== value) onChange(option.value); }}>{option.label}{option.hint && <small>{option.hint}</small>}</button>)}</div>{children}</fieldset>;
}

/** Day and start time. An open choice, such as the best day or right now, comes first and is stored as null. */
export function DayAndTime({ days, day, openDay, onDay, time, openTime, times, onTime }: {
  /** How many days ahead can be planned. */
  days: number; day: string | null; openDay?: string; onDay: (day: string | null) => void; time: string | null; openTime?: string; times: string[]; onTime: (time: string | null) => void;
}) {
  const t = useTranslations();
  const today = swissDay(new Date().toISOString()), dates = Array.from({ length: days + 1 }, (_, index) => addDays(today, index));
  return <div className="journey-time">
    <label>{t("walks.planner.day")}<select value={day && dates.includes(day) ? day : openDay ? "" : today} onChange={(event) => onDay(event.target.value || null)}>
      {openDay && <option value="">{openDay}</option>}
      {dates.map((date) => <option key={date} value={date}>{date === today ? t("walks.hike.today") : t(weekdayKey(date))}, {formatDate(`${date}T12:00:00Z`, t, "dayMonth")}</option>)}
    </select></label>
    <label>{t("walks.planner.startTime")}<select value={time ?? ""} onChange={(event) => onTime(event.target.value || null)}>
      {openTime && <option value="">{openTime}</option>}
      {times.map((choice) => <option key={choice}>{choice}</option>)}
    </select></label>
  </div>;
}
