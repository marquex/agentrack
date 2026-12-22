import { test, expect } from "@playwright/test";

/** A browser-only manual workflow against Playwright's owned, non-Git temp fixture. */
test("manual issue, dependency, roadmap, milestone, and honest sync flow", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const rootTitle = `Manual root ${suffix}`;
  const childTitle = `Manual child ${suffix}`;
  const blockerTitle = `Manual blocker ${suffix}`;
  const roadmapTitle = `Manual roadmap ${suffix}`;
  const milestoneTitle = `Manual milestone ${suffix}`;
  const targetDate = "2031-06-15";

  const createIssue = async (title: string) => {
    await page.getByRole("button", { name: /New Issue/ }).click();
    await page.getByPlaceholder("Issue title").fill(title);
    const created = page.waitForResponse((response) => response.url().includes("/api/issues") && response.request().method() === "POST" && response.status() === 201);
    await page.locator('button[type="submit"]').filter({ hasText: "Create Issue" }).click();
    const response = await created;
    return (await response.json()).id as string;
  };

  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Issues/ })).toBeVisible();
  const rootId = await createIssue(rootTitle);
  await page.goto(`/issues/${rootId}`);
  await expect(page.getByRole("heading", { name: rootTitle })).toBeVisible();

  // Create the child through the hierarchy control, not by pre-seeding the API.
  await page.getByRole("button", { name: "Create sub-issue" }).click();
  await expect(page.getByRole("heading", { name: /Create New Issue/ })).toBeVisible();
  await page.getByPlaceholder("Issue title").fill(childTitle);
  const childResponsePromise = page.waitForResponse((response) => response.url().includes("/api/issues") && response.request().method() === "POST" && response.status() === 201);
  await page.locator('button[type="submit"]').filter({ hasText: "Create Issue" }).click();
  const childId = (await childResponsePromise).json().then((body) => body.id as string);
  await expect(page.getByText(childTitle)).toBeVisible();
  const resolvedChildId = await childId;
  await page.goto(`/issues/${resolvedChildId}`);

  // Create a separate root issue, then explicitly add it as the child's blocker.
  await page.goto("/");
  const blockerId = await createIssue(blockerTitle);
  await page.goto(`/issues/${resolvedChildId}`);
  await page.getByRole("button", { name: "Add blockage" }).click();
  const blockerSearch = page.getByPlaceholder("Search issues to block by...");
  await blockerSearch.fill(blockerTitle);
  await expect(page.getByText(blockerTitle).last()).toBeVisible();
  await page.getByText(blockerTitle).last().click();
  const addBlockage = page.waitForResponse((response) => response.url().includes("/blockages") && response.request().method() === "POST" && response.ok());
  await page.getByRole("button", { name: /Add blockage/i }).last().click();
  await addBlockage;
  await expect(page.getByRole("link", { name: `View blocker issue ${blockerId}` })).toBeVisible();
  await expect(page.getByText("active", { exact: true })).toBeVisible();

  // Create roadmap and trigger-backed dated milestone entirely through forms.
  await page.getByRole("link", { name: "Roadmaps", exact: true }).click();
  await page.getByLabel("Roadmap title").fill(roadmapTitle);
  await page.getByRole("button", { name: "Create roadmap" }).click();
  await expect(page.getByRole("heading", { name: `Milestones in ${roadmapTitle}` })).toBeVisible();
  const milestoneForm = page.locator("form").filter({ has: page.getByRole("heading", { name: "Create milestone" }) });
  await milestoneForm.getByLabel("Title").fill(milestoneTitle);
  await milestoneForm.getByLabel("Target completion date (optional)").fill(targetDate);
  await milestoneForm.getByLabel("Trigger issue ID (optional)").fill(resolvedChildId);
  const milestoneResponse = page.waitForResponse((response) => response.url().includes("/api/milestones") && response.request().method() === "POST" && response.status() === 201);
  await milestoneForm.getByRole("button", { name: "Create milestone" }).click();
  await milestoneResponse;
  const milestoneRow = page.locator("li").filter({ hasText: milestoneTitle });
  await expect(milestoneRow).toContainText("Status: goal");
  await expect(milestoneRow).toContainText(targetDate);
  await expect(milestoneRow).toContainText(resolvedChildId);

  await milestoneRow.getByRole("button", { name: "Remaining work" }).click();
  await expect(page.getByRole("heading", { name: "Remaining work" })).toBeVisible();
  await expect(page.getByText(childTitle, { exact: false })).toBeVisible();
  await expect(page.getByText(blockerTitle, { exact: false })).toBeVisible();
  await expect(page.getByText(/\d+ open and 0 closed issue/)).toBeVisible();

  // Closing/reopening the trigger derives milestone status only; it must not resolve edges.
  await page.goto(`/issues/${resolvedChildId}`);
  const statusControl = page.getByRole("combobox").first();
  await statusControl.click();
  await page.getByRole("option", { name: "closed", exact: true }).click();
  await expect(statusControl).toContainText("closed");
  await page.getByRole("link", { name: "Roadmaps", exact: true }).click();
  await expect(milestoneRow).toContainText("Status: completed");
  await milestoneRow.getByRole("button", { name: "Remaining work" }).click();
  await expect(page.getByText(/\d+ open and 1 closed issue/)).toBeVisible();
  await expect(page.getByText(/active\)/)).toBeVisible();

  await page.goto(`/issues/${resolvedChildId}`);
  await page.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "idea", exact: true }).click();
  await expect(page.getByRole("combobox").first()).toContainText("idea");
  await page.getByRole("link", { name: "Roadmaps", exact: true }).click();
  await expect(milestoneRow).toContainText("Status: goal");
  await milestoneRow.getByRole("button", { name: "Remaining work" }).click();
  await expect(page.getByText(/\d+ open and 0 closed issue/)).toBeVisible();
  await expect(page.getByText(/active\)/)).toBeVisible();

  // Fixture is intentionally not a Git repo: UI must state unknown freshness and failed sync honestly.
  await expect(page.getByText("Remote unknown · Freshness unknown")).toBeVisible();
  const pushResponsePromise = page.waitForResponse((response) => response.url().includes("/api/sync/push"));
  await page.getByRole("button", { name: /Push/ }).click();
  const pushResponse = await pushResponsePromise;
  expect(pushResponse.status()).toBe(400);
  const pushBody = await pushResponse.json();
  expect(pushBody).toMatchObject({ error: true, code: "NOT_A_GIT_REPO" });
  expect(pushBody.synced).not.toBe(true);
  expect(pushBody.message).toMatch(/git repository/i);
  await expect(page.getByText(/git repository/i)).toBeVisible();
  const pullResponsePromise = page.waitForResponse((response) => response.url().includes("/api/sync/pull"));
  await page.getByRole("button", { name: /Pull/ }).click();
  const pullResponse = await pullResponsePromise;
  expect(pullResponse.status()).toBe(400);
  const pullBody = await pullResponse.json();
  expect(pullBody).toMatchObject({ error: true, code: "NOT_A_GIT_REPO" });
  expect(pullBody.updated).not.toBe(false);
  expect(pullBody.message).toMatch(/git repository/i);
  await expect(page.getByText(/git repository/i)).toBeVisible();
});
