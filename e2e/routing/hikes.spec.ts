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
  await expect(panel.getByRole("combobox", { name: "Wann?" }).getByRole("option").nth(1)).toHaveText(/^Heute, /);
  await panel.getByRole("switch", { name: /Höhenangst/ }).check();
  await panel.getByRole("switch", { name: /Mit Hund/ }).check();
  await panel.getByRole("slider", { name: /Reisezeit pro Person/ }).fill("180");
  await panel.getByRole("combobox", { name: "Treffen um" }).selectOption("11:00");
  await submit.click();

  const results = panel.getByRole("region", { name: "Eure Wanderungen" });
  await expect(results).toBeVisible({ timeout: 20_000 });
  const best = results.getByRole("article").first();
  await expect(best).toContainText("Klar, 18 °C");
  await expect(best).toContainText(/Bänkli/);
  await expect(best).toContainText("Treffpunkt 11:00 Uhr");
  await best.getByText("Hinfahrt: Fahrplan").first().click();
  await expect(best.getByText("IC 8 Richtung Zürich HB").first()).toBeVisible();
  await best.getByText("Heimfahrt: Fahrplan").first().click();
  await expect(best.getByText(/Ab \d\d:\d\d Uhr von/).first()).toBeVisible();
  await expect(best.getByText("BUS 31 Richtung Lindenhof").filter({ visible: true })).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("hike-timetable.png") });

  await page.reload();
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  await expect(panel.getByRole("group", { name: "Zweiter Start" })).toContainText("Bahnhofplatz 1, Zürich");
  await expect(panel.getByRole("switch", { name: /Höhenangst/ })).toBeChecked();
  await expect(panel.getByRole("slider", { name: /Reisezeit pro Person/ })).toHaveValue("180");
  await expect(panel.getByRole("switch", { name: /Mit Hund/ })).toBeChecked();
});
