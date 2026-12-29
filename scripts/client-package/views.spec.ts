import { expect, test } from "@playwright/test";

for (const view of ["board", "tags", "map"] as const) {
  test(`packed ${view} SSR hydrates and follows supplied navigation`, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type())) errors.push(message.text());
    });
    const address = `http://127.0.0.1:4182/${view}.html`;
    const response = await request.get(address);
    expect(response.ok()).toBe(true);
    // Confirm meaningful HTML exists before running client JavaScript.
    expect(await response.text()).toContain(view === "map" ? "General" : "Packed board 日本語");
    await page.goto(address);
    await expect(page.locator("body")).toHaveAttribute("data-packaged-client", "ready");
    if (view === "board") {
      await expect(
        page.getByRole("button", { name: "Card: Packed board 日本語 :release", exact: true }),
      ).toBeVisible();
    } else if (view === "tags") {
      const excerpt = page.getByText("Packed board 日本語 release", { exact: true });
      await expect(excerpt).toBeVisible();
      await expect(excerpt.getByText("release", { exact: true })).toBeVisible();
    } else {
      await expect(
        page.locator(
          'svg[aria-label="Namespaces and partitions by card count, with the scopes and tags that cross between them"]',
        ),
      ).toBeVisible();
      const zoom = page.getByRole("button", { name: "Zoom in", exact: true });
      await zoom.click();
      await expect(page.getByRole("button", { name: "110%", exact: true })).toBeEnabled();
    }
    const destination =
      view === "board"
        ? "/packed/tags/?namespaceId=packed#tag=release"
        : view === "tags"
          ? "/packed/board/?namespaceId=packed&card=card"
          : "/packed/board/?namespaceId=packed";
    const link = page.locator(`a[href="${destination}"]`).first();
    await expect(link).toBeVisible();
    // The host owns destination handling. Capture the URL without loading an application route.
    await page.route("**/packed/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Host destination</title>Host destination",
      }),
    );
    await link.click();
    await expect(page).toHaveURL("http://127.0.0.1:4182" + destination);
    await expect(page.getByText("Host destination", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("packed editor accepts input and undo after hydration", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  await page.goto("http://127.0.0.1:4182");
  await expect(page.locator("body")).toHaveAttribute("data-packaged-client", "ready");
  const sink = page.getByTestId("editor-sink");
  await sink.focus();
  await sink.press("Home");
  await sink.pressSequentially("X");
  await expect(page.getByTestId("editor-surface")).toContainText("XPacked editor 日本語");
  await sink.press("Control+z");
  await expect(page.getByTestId("editor-surface")).toContainText("Packed editor 日本語");
  await expect(page.getByTestId("editor-surface")).not.toContainText("XPacked editor");
  expect(errors).toEqual([]);
});

if (process.env.KOZANE_BENCHMARK_BOARD) {
  for (const count of [1000, 5000, 10000]) {
    test(`board scroll benchmark with ${count} cards`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.goto("http://127.0.0.1:4182/board.html?benchmarkCards=" + count);
      await expect(page.locator("body")).toHaveAttribute("data-packaged-client", "ready", {
        timeout: 60000,
      });
      await expect(page.locator("[data-card-id]")).toHaveCount(count);
      const intervals = await page.locator("[data-canvas-surface]").evaluate(async (canvas) => {
        await document.fonts.ready;
        const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
        const heights = [...canvas.querySelectorAll<HTMLElement>("[data-card-id]")].map(
          (el) => el.offsetHeight,
        );
        const distance = canvas.scrollHeight - canvas.clientHeight;
        if (distance <= 0 || heights.some((h) => !h)) throw Error("Board layout unavailable");
        const times: number[] = [];
        let last = await frame();
        for (let n = 0; n <= 120; n++) {
          canvas.scrollTop = (n / 120) * distance;
          const now = await frame();
          if (n > 0) times.push(now - last);
          last = now;
        }
        const elements = canvas.querySelectorAll<HTMLElement>("[data-card-id]");
        if (heights.some((height, i) => height !== elements[i].offsetHeight))
          throw Error("Card height changed while scrolling");
        return times.sort((a, b) => a - b);
      });
      console.log(
        JSON.stringify({
          count,
          medianMs: intervals[60],
          p95Ms: intervals[113],
          maxMs: intervals.at(-1),
        }),
      );
    });
  }
}
