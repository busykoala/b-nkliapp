import { expect, test, type Page } from "@playwright/test";
import hikes from "../../src/features/hikes/hikes.generated.json" with { type: "json" };
import { fixtureDatabase } from "../support/database";

const middleOf = (line: string) => {
  const points = line.split(" ").map((pair) => pair.split(",").map(Number));
  const [longitude, latitude] = points[Math.floor(points.length / 2)];
  return { longitude, latitude };
};

test.beforeAll(() => {
  const database = fixtureDatabase();
  const insert = database.prepare("INSERT OR REPLACE INTO food_places(source_id,kind,name,latitude,longitude,opening_hours) VALUES(?,?,?,?,?,?)");
  database.transaction(() => {
    for (const hike of hikes) {
      const { latitude, longitude } = middleOf(hike.line);
      insert.run(`test-${hike.id}`, "cafe", "Café am Weg", latitude, longitude, "Mo-Su 09:00-18:00");
    }
  })();
  database.close();
});

/** Web Mercator, so that a place drawn on the canvas can be tapped. */
async function tapOnMap(page: Page, point: { longitude: number; latitude: number }) {
  const map = page.locator(".benchly-map");
  const [latitude, longitude, zoom] = await map.evaluate(({ dataset }) => [dataset.centerLatitude, dataset.centerLongitude, dataset.zoom].map(Number));
  const world = 512 * 2 ** zoom, y = (degrees: number) => Math.asinh(Math.tan(degrees * Math.PI / 180)) / (2 * Math.PI);
  const box = (await map.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2 + (point.longitude - longitude) / 360 * world, box.y + box.height / 2 - (y(point.latitude) - y(latitude)) * world);
}

test("a chosen hike fills the screen with the walker's position and open cafés", async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("button", { name: "Wanderung mit Anreise" }).click();
  await panel.getByRole("button", { name: "Zu zweit: zweiten Start hinzufügen" }).click();
  for (const [group, query, option] of [["Erster Start", "Bern", "Bern Haltestelle"], ["Zweiter Start", "Zürich", "Bahnhofplatz 1, Zürich Adresse"]]) {
    const start = panel.getByRole("group", { name: group });
    await start.getByRole("combobox").fill(query);
    await start.getByRole("option", { name: option }).click();
  }
  await panel.getByRole("button", { name: "Wanderungen finden" }).click();
  const chosen = panel.getByRole("article").nth(1);
  await expect(chosen).toBeVisible({ timeout: 20_000 });
  const name = (await chosen.getByRole("heading").first().innerText()).replace(/^\d+\. /, "");
  await chosen.getByRole("button", { name: "Auf der Karte zeigen" }).click();

  const search = page.getByRole("combobox", { name: "Ort suchen" });
  await expect(panel).toHaveAttribute("data-snap", "peek");
  await expect(panel).toContainText(name);
  await expect(search).toBeHidden();

  const map = page.locator(".benchly-map");
  await expect(map).toHaveAttribute("data-camera-moving", "false");
  const hike = hikes.find((candidate) => candidate.name === name)!;
  const cafe = page.getByText("Café am Weg");
  await expect(async () => {
    await tapOnMap(page, middleOf(hike.line));
    await expect(cafe).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByText(/: geöffnet 09:00–18:00/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("hike-map.png") });
  await page.getByRole("button", { name: "Einkehrmöglichkeiten ausblenden" }).click();
  await expect(cafe).toHaveCount(0);

  const { latitude, longitude } = hike.start;
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude, longitude, accuracy: 8 });
  await page.getByRole("button", { name: "Meinen Standort anzeigen", exact: true }).click();
  await expect(map).toHaveAttribute("data-location-mode", "north");
  await expect(map).toHaveAttribute("data-center-latitude", latitude.toFixed(6));
  await page.screenshot({ path: testInfo.outputPath("hike-location.png") });

  await panel.getByRole("button", { name: /Ganz öffnen|vergrössern/ }).click();
  await expect(panel.getByRole("region", { name: "Deine Wanderungen" })).toBeVisible();
  await expect(search).toBeVisible();
});

test("a walk from the doorstep offers the same full map", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Unterwegs", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Spaziergang entdecken" });
  await panel.getByRole("combobox", { name: "Start: Adresse oder Haltestelle" }).fill("Zürich");
  await panel.getByRole("option", { name: "Bahnhofplatz 1, Zürich Adresse" }).click();
  await panel.getByRole("button", { name: "Bänkli-Spaziergang finden" }).click();
  const chosen = panel.getByRole("article").nth(1);
  await expect(chosen).toBeVisible({ timeout: 18_000 });
  const name = (await chosen.getByRole("heading").first().innerText()).replace(/^\d+\. /, "");
  const food = page.waitForResponse((response) => response.request().method() === "POST" && Boolean(response.request().postData()?.includes("geometry")));
  await chosen.getByRole("button", { name: "Auf der Karte zeigen" }).click();
  expect((await food).ok()).toBe(true);
  await expect(panel).toHaveAttribute("data-snap", "peek");
  await expect(panel).toContainText(name);
  await expect(page.getByRole("button", { name: "Einkehrmöglichkeiten ausblenden" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Meinen Standort anzeigen", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: /Ganz öffnen|vergrössern/ }).click();
  await expect(chosen).toHaveAttribute("data-selected", "true");
  await expect(chosen.getByText("Wegbeschreibung")).toBeVisible();
});
