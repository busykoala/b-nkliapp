import { expect, it, vi } from "vitest";
import { NEW_WALK_DRAFT } from "./model";

const { saveWalkDraft } = vi.hoisted(() => ({ saveWalkDraft: vi.fn(async () => {}) }));
vi.mock("@/app/actions/walk-draft", () => ({ saveWalkDraft }));
import { saveDraft, settleDraftSaves } from "./draft-saves";

it("sends only the latest of several quick changes", async () => {
  let finishFirst = () => {};
  saveWalkDraft.mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; }));
  saveDraft({ ...NEW_WALK_DRAFT, selected: "first" });
  await vi.waitFor(() => expect(saveWalkDraft).toHaveBeenCalledTimes(1));
  for (const selected of ["second", "third", "last"]) saveDraft({ ...NEW_WALK_DRAFT, selected });
  finishFirst();
  await settleDraftSaves();
  expect(saveWalkDraft.mock.calls.map(([draft]: unknown[]) => (draft as { selected: string }).selected)).toEqual(["first", "last"]);
});
