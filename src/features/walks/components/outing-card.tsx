"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Map as MapIcon } from "lucide-react";
import styles from "./outing-card.module.css";

/** Suggestions look and work the same for walks and hikes. */
export function OutingList({ title, children }: { title: string; children: ReactNode }) {
  return <><h2 className={styles.title}>{title}</h2><ol className={styles.list}>{children}</ol></>;
}

export function OutingCard({ number, name, selected, onShowMap, children, details }: {
  number: number; name: string; selected: boolean; onShowMap: () => void; children: ReactNode; details?: ReactNode;
}) {
  const t = useTranslations();
  return <li><article className={styles.card} data-selected={selected}>
    <h3>{number}. {name}</h3>
    {children}
    <button type="button" className={styles.show} onClick={onShowMap}><MapIcon size={18} aria-hidden="true" />{t("walks.hike.result.show")}</button>
    {selected && details}
  </article></li>;
}
