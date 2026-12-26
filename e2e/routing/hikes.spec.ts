import { expect, test } from "@playwright/test";

test("two people find a hike from the walk planner and keep their choices after a reload", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("button", { name: "Zu zweit: zweiten Start hinzufügen" }).click();
  const submit = panel.getByRole("button", { name: "Wanderungen finden" });
  await expect(submit).toBeDisabled();
  for (const [group, query, option] of [["Erster Start", "Bern", "Bern Haltestelle"], ["Zweiter Start", "Zürich", "Bahnhofplatz 1, Zürich Adresse"]]) {
    const start = panel.getByRole("group", { name: group });
    await start.getByRole("combobox").fill(query);
    await start.getByRole("option", { name: option }).click();
    await expect(start.locator(".journey-start-summary")).toBeVisible();
  }
  await panel.getByRole("switch", { name: /Höhenangst/ }).check();
  await submit.click();

  const results = panel.getByRole("region", { name: "Eure Wanderungen" });
  await expect(results).toBeVisible({ timeout: 20_000 });
  const best = results.getByRole("article").first();
  await expect(best).toContainText("Klar, 18 °C");
  await expect(best).toContainText(/Bänkli/);
  await expect(best.getByRole("button", { name: "Hinfahrt ab Bern" })).toBeVisible();
  await results.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("hike-results.png") });

  await best.getByRole("button", { name: "Hinfahrt ab Bern" }).click();
  const journey = page.getByRole("complementary", { name: "Dein Weg zum Bänkli" });
  await expect(journey.getByRole("heading", { name: "Deine Hinfahrt" })).toBeVisible();
  await expect(journey.locator(".journey-start-summary")).toContainText("Bern");
  await page.reload();
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  await expect(panel.getByRole("group", { name: "Zweiter Start" })).toContainText("Bahnhofplatz 1, Zürich");
  await expect(panel.getByRole("switch", { name: /Höhenangst/ })).toBeChecked();
});
