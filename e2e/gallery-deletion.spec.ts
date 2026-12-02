import { test, expect, type Page } from "@playwright/test";

/** 每个用例由 Playwright 新建浏览器上下文，只使用临时站点数据库。 */
async function seed(page: Page, id = "collect-a", withIndependent = true) {
  await page.evaluate(async ({ id, withIndependent }) => {
    const open = (name: string, store: string) => new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const put = async (name: string, store: string, records: object[]) => {
      const db = await open(name, store);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(store, "readwrite");
          records.forEach((record) => tx.objectStore(store).put(record));
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    };
    const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6YvQAAAAASUVORK5CYII="), (letter) => letter.charCodeAt(0));
    const blob = new Blob([bytes], { type: "image/png" });
    const source = { engine: "agnes", prompt: id };
    await put("jiaru-gallery", "collects", [{ id, createdAt: Date.now(), source, blob }]);
    const work = {
      id: `${id}-work`, type: "ai-result", title: id, source: { ...source, collectId: id },
      previewBlob: blob, createdAt: Date.now(), updatedAt: Date.now(), storageStatus: "local-only", metadata: {},
    };
    await put("jiaru-works", "works", [
      work,
      ...(withIndependent ? [
        { ...work, id: "editor-kept", type: "editor-result" },
        { ...work, id: "ar-kept", type: "ar-config" },
      ] : []),
    ]);
    window.dispatchEvent(new Event("jiaru-gallery-change"));
  }, { id, withIndependent });
}

async function snapshot(page: Page) {
  return page.evaluate(async () => {
    async function records(name: string, store: string) {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: "id" });
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<Array<{ id: string; complete?: boolean; intentId?: string; undoUntil?: number }>>((resolve, reject) => {
          const tx = db.transaction(store, "readonly");
          const read = tx.objectStore(store).getAll();
          tx.oncomplete = () => resolve(read.result);
          tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    }
    return {
      collects: (await records("jiaru-gallery", "collects")).map((record) => record.id).sort(),
      works: (await records("jiaru-works", "works")).map((record) => record.id).sort(),
      receipts: await records("jiaru-collect-deletions", "deletions"),
    };
  });
}

function card(page: Page, id = "collect-a") {
  return page.locator(".group").filter({ has: page.locator(`a[href="/ai-generate?collect=${id}"]`) });
}

test("单删5秒撤销保留两库，超时删除关联副本并保留独立作品", async ({ page }) => {
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(card(page)).toBeVisible();
  await page.clock.fastForward(6000);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  await page.clock.fastForward(5100);
  await expect.poll(async () => (await snapshot(page)).collects).toEqual([]);
  await expect.poll(async () => (await snapshot(page)).works).toEqual(["ar-kept", "editor-kept"]);
  await expect.poll(async () => (await snapshot(page)).receipts[0]?.complete).toBe(true);
});

test("清空确认锁定原列表，弹窗开启后新增收录保留", async ({ page }) => {
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  await page.getByRole("button", { name: "清空全部", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "清空全部收录？" });
  await expect(dialog).toBeVisible();
  await seed(page, "collect-new", false);
  await expect(dialog).toContainText("已选的 1 条收录");
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).collects).toEqual(["collect-new"]);
  await expect.poll(async () => (await snapshot(page)).works).toEqual(["ar-kept", "collect-new-work", "editor-kept"]);
  await expect(card(page, "collect-new")).toBeVisible();
});

test("跨标签页同步删除和重新打开后的持久状态", async ({ page, context }) => {
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  const other = await context.newPage();
  await other.goto("/gallery");
  await expect(card(other)).toBeVisible();
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  await expect(card(other)).toHaveCount(0);
  await page.clock.fastForward(5100);
  await expect.poll(async () => (await snapshot(page)).collects).toEqual([]);
  await other.reload();
  await expect(card(other)).toHaveCount(0);
  await expect.poll(async () => (await snapshot(other)).works).toEqual(["ar-kept", "editor-kept"]);
});

test("原生IndexedDB删除故障显示重试，恢复后完成两库清理", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  await page.evaluate(() => {
    const state = window as typeof window & { failWorkDeletion?: boolean };
    state.failWorkDeletion = true;
    const original = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      if (this.name === "works" && state.failWorkDeletion) throw new DOMException("temporary failure", "UnknownError");
      return original.call(this, key);
    };
  });
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  await page.clock.fastForward(5100);
  await expect(page.getByRole("button", { name: "重试清理", exact: true })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
  const retry = page.getByRole("button", { name: "重试清理", exact: true });
  // 保持故障直到用户真正点击，避免自动恢复先完成并卸载重试按钮。
  await retry.evaluate(button => button.addEventListener("click", () => {
    (window as typeof window & { failWorkDeletion?: boolean }).failWorkDeletion = false;
  }, { capture: true, once: true }));
  await retry.click();
  await expect.poll(async () => (await snapshot(page)).works).toEqual(["ar-kept", "editor-kept"]);
  await expect.poll(async () => (await snapshot(page)).collects).toEqual([]);
  await expect.poll(async () => (await snapshot(page)).receipts[0]?.complete).toBe(true);
  await expect(retry).toBeHidden();
  await expect(page.getByText("部分收录仍待清理，请点击重试。", { exact: true })).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("撤销期刷新页面沿用原期限，剩余时间内仍可撤销", async ({ page }) => {
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  const originalDeadline = await page.evaluate(async () => {
    const request = indexedDB.open("jiaru-collect-deletions", 1);
    const db = await new Promise<IDBDatabase>((resolve) => { request.onsuccess = () => resolve(request.result); });
    try {
      return await new Promise<number>((resolve) => {
        const tx = db.transaction("deletions", "readonly");
        const read = tx.objectStore("deletions").get("collect-a");
        tx.oncomplete = () => resolve(read.result.undoUntil);
      });
    } finally { db.close(); }
  });
  await page.clock.fastForward(1000);
  await page.reload();
  await expect(page.getByRole("button", { name: "撤销", exact: true })).toBeVisible();
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
  expect(await page.evaluate(() => Date.now())).toBeLessThan(originalDeadline);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(card(page)).toBeVisible();
  await page.clock.fastForward(6000);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
});

test("连续删除沿用每条原来的5秒期限", async ({ page }) => {
  await page.goto("/gallery");
  await seed(page);
  await seed(page, "collect-b", false);
  await expect(card(page)).toBeVisible();
  await expect(card(page, "collect-b")).toBeVisible();
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  await page.clock.fastForward(1000);
  await card(page, "collect-b").getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(2);
  expect((await snapshot(page)).collects).toEqual(["collect-a", "collect-b"]);
  await page.clock.fastForward(3300);
  expect((await snapshot(page)).collects).toEqual(["collect-a", "collect-b"]);
  await page.clock.fastForward(800);
  await expect.poll(async () => (await snapshot(page)).collects).toEqual(["collect-b"]);
  await page.clock.fastForward(1100);
  await expect.poll(async () => (await snapshot(page)).collects).toEqual([]);
});

test("旧标签页撤销条不会取消同一收录的新一轮删除", async ({ page, context }) => {
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  await page.clock.install();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts.length).toBe(1);
  const other = await context.newPage();
  await other.goto("/gallery");
  await expect(other.getByRole("button", { name: "撤销", exact: true })).toBeVisible();
  await other.clock.install();
  const oldIntentId = (await snapshot(page)).receipts[0].intentId;
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(card(page)).toBeVisible();
  await card(page).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(page)).receipts[0]?.intentId).not.toBe(oldIntentId);
  const current = (await snapshot(page)).receipts[0];
  expect(current.intentId).toBeTruthy();
  await other.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(other.getByText("删除状态已变化，请重新查看图库。", { exact: true })).toBeVisible();
  expect((await snapshot(page)).receipts[0]).toEqual(current);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(card(page)).toBeVisible();
  await page.clock.fastForward(6000);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
});

test("旧页面清空标记失败后，自动恢复保留另一标签新删除的完整撤销期", async ({ page, context }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  await page.goto("/gallery");
  await seed(page);
  await expect(card(page)).toBeVisible();
  const other = await context.newPage();
  await other.goto("/gallery");
  await expect(card(other)).toBeVisible();
  await page.clock.install();
  await other.clock.install();
  await page.evaluate(() => {
    const state = window as typeof window & { failDeletionIntent?: boolean };
    state.failDeletionIntent = true;
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "deletions" && state.failDeletionIntent) throw new DOMException("temporary failure", "UnknownError");
      return key === undefined ? original.call(this, value) : original.call(this, value, key);
    };
  });
  await page.getByRole("button", { name: "清空全部", exact: true }).click();
  await page.getByRole("dialog", { name: "清空全部收录？" }).getByRole("button", { name: "清空", exact: true }).click();
  await expect(page.getByText(/部分收录删除未完成/)).toBeVisible();
  await expect(card(page)).toBeVisible();
  expect((await snapshot(page)).receipts).toEqual([]);
  await page.evaluate(() => { (window as typeof window & { failDeletionIntent?: boolean }).failDeletionIntent = false; });
  await card(other).getByRole("button", { name: "删除这条收录（5 秒内可撤销）" }).click();
  await expect.poll(async () => (await snapshot(other)).receipts.length).toBe(1);
  const current = (await snapshot(other)).receipts[0];
  expect(current.undoUntil).toBeGreaterThan(await other.evaluate(() => Date.now()));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(1000);
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText(/部分收录删除未完成/)).toBeVisible();
  expect((await snapshot(page)).receipts[0]).toEqual(current);
  expect((await snapshot(page)).collects).toEqual(["collect-a"]);
  expect((await snapshot(page)).works).toContain("collect-a-work");
  await other.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(card(other)).toBeVisible();
  await other.clock.fastForward(6000);
  expect((await snapshot(other)).collects).toEqual(["collect-a"]);
  expect(pageErrors).toEqual([]);
});
