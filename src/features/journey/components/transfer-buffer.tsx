import { useTranslations } from "next-intl";
import { TRANSFER_BUFFERS, type JourneyQuery } from "@/features/journey/model";

type Buffer = JourneyQuery["bufferMinutes"];

export function TransferBuffer({ value, onChange }: { value: Buffer; onChange: (value: Buffer) => void }) {
  const t = useTranslations();
  return <fieldset className="journey-buffer"><legend>{t("journey.planner.buffer")}</legend><div>{TRANSFER_BUFFERS.map((minutes) => <button type="button" key={minutes} aria-pressed={value === minutes} onClick={() => onChange(minutes)}><span>+{minutes}</span><small>min</small></button>)}</div></fieldset>;
}
