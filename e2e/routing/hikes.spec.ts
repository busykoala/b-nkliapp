import { expect, test } from "@playwright/test";

test("two people find a hike from the walk planner and keep their choices after a reload", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("button", { name: "Wanderung mit Anreise" }).click();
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
  await panel.locator("summary").filter({ hasText: "Optionen" }).click();
  await panel.getByRole("switch", { name: /Höhenangst/ }).check();
  await panel.getByRole("switch", { name: /Mit Hund/ }).check();
  await panel.getByRole("slider", { name: /Längste Anreise/ }).fill("180");
  await panel.getByRole("combobox", { name: "Start um" }).selectOption("11:00");
  await submit.click();

  const results = panel.getByRole("region", { name: "Deine Wanderungen" });
  await expect(results).toBeVisible({ timeout: 20_000 });
  const best = results.getByRole("article").first();
  await expect(best).toContainText("Klar, 18 °C");
  await expect(best).toContainText(/Bänkli/);
  await expect(best).toContainText("Start 11:00 Uhr");
  await best.getByText("Hinfahrt: Fahrplan").first().click();
  await expect(best.getByText("IC 8 Richtung Zürich HB").first()).toBeVisible();
  await best.getByText("Heimfahrt: Fahrplan").first().click();
  await expect(best.getByText(/Ab \d\d:\d\d Uhr von/).first()).toBeVisible();
  await expect(best.getByText("BUS 31 Richtung Lindenhof").filter({ visible: true })).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("hike-timetable.png") });

  await page.reload();
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  await expect(best).toBeVisible();
  await panel.getByText("Plan anpassen").click();
  await panel.locator("summary").filter({ hasText: "Optionen" }).click();
  await expect(panel.getByRole("group", { name: "Zweiter Start" })).toContainText("Bahnhofplatz 1, Zürich");
  await expect(panel.getByRole("switch", { name: /Höhenangst/ })).toBeChecked();
  await expect(panel.getByRole("slider", { name: /Längste Anreise/ })).toHaveValue("180");
  await expect(panel.getByRole("switch", { name: /Mit Hund/ })).toBeChecked();
});

test("one person finds hikes with the same choices and keeps the walk plan", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("button", { name: "ca. 120 min" }).click();
  await panel.getByRole("combobox", { name: "Start: Adresse oder Haltestelle" }).fill("Bern");
  await panel.getByRole("option", { name: "Bern Haltestelle" }).click();
  await panel.getByRole("button", { name: "Wanderung mit Anreise" }).click();
  await expect(panel.locator(".journey-start-summary")).toContainText("Bern");
  await panel.getByRole("button", { name: "Wanderungen finden" }).click();
  const results = panel.getByRole("region", { name: "Deine Wanderungen" });
  await expect(results.getByRole("article").first()).toBeVisible({ timeout: 20_000 });
  await expect(results.getByRole("article").first().getByRole("region", { name: "Anreise" }).getByRole("listitem").filter({ hasText: "Bern" })).toHaveCount(1);
  await panel.getByText("Plan anpassen").click();
  await panel.getByRole("button", { name: "Spaziergang ab hier" }).click();
  await expect(panel.getByRole("button", { name: "ca. 120 min" })).toHaveAttribute("aria-pressed", "true");
});

test("switching the kind of outing before choosing a start keeps the walk settings", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("button", { name: "Einfache Strecke" }).click();
  await panel.getByRole("button", { name: "Wanderung mit Anreise" }).click();
  await panel.getByRole("button", { name: "Spaziergang ab hier" }).click();
  await expect(panel.getByRole("button", { name: "Einfache Strecke" })).toHaveAttribute("aria-pressed", "true");
});
