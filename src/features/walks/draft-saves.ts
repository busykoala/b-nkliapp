import { saveWalkDraft } from "@/app/actions/walk-draft";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { createSerializedSaveQueue } from "@/lib/serialized-save-queue";

const saves = createSerializedSaveQueue();
let unsaved: WalkDraftSnapshot | null = null;

/** Walks and hikes write the same draft, one save after the other. Every save holds the whole draft, so only the latest one waiting matters. Results are stored by the server. */
export function saveDraft(draft: WalkDraftSnapshot) {
  const waiting = unsaved !== null;
  unsaved = draft;
  if (waiting) return;
  saves.enqueue(async () => {
    const { kind, origin, settings, selected, extras, dirty, hike } = unsaved!;
    unsaved = null;
    await saveWalkDraft({ kind, origin, settings, selected, extras, dirty, hike: { second: hike.second, settings: hike.settings, selected: hike.selected, dirty: hike.dirty } });
  });
}

export const settleDraftSaves = () => saves.settle();
