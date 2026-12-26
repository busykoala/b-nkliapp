"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { settleDraftSaves } from "@/features/walks/draft-saves";

export function OutingFooter({ onEnd, children }: { onEnd: () => Promise<void>; children: ReactNode }) {
  const t = useTranslations();
  const [ending, setEnding] = useState(false);
  const end = async () => {
    setEnding(true);
    try {
      // A save still on its way must not bring the ended outing back.
      await settleDraftSaves();
      await onEnd();
    } finally { setEnding(false); }
  };
  return <footer className="journey-sources"><details><summary>{t("routing.controls.goodToKnow")}</summary>{children}<p>{t("walks.information.privacy")}</p></details><button type="button" className="walk-end-action" disabled={ending} onClick={() => void end()}>{t("walks.planner.end")}</button></footer>;
}
