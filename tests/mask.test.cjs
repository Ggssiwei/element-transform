const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");

test("toolbar action broadcasts the pick event to the tab's frames", async () => {
  let click;
  let injection;
  vm.runInNewContext(fs.readFileSync(path.join(root, "background.js"), "utf8"), {
    chrome: {
      action: { onClicked: { addListener: (listener) => (click = listener) } },
      scripting: { executeScript: async (options) => (injection = options) },
      runtime: { onMessage: { addListener() {} } },
    },
  });
  await click({ id: 17 });
  assert.equal(injection.target.tabId, 17);
  assert.equal(injection.target.allFrames, true);
  assert.equal(injection.args[0], "et:toggle-pick");
});

test("unpacked extension: create, edit, drag and remove independent masks", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "element-transform-test-"));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      viewport: { width: 1200, height: 800 },
      args: ["--disable-extensions-except=" + root, "--load-extension=" + root],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    assert.match(worker.url(), /^chrome-extension:/);
    const page = await context.newPage();
    await page.route("https://et-mask.test/", (route) => route.fulfill({
      contentType: "text/html",
      body: "<html><body><button id='target' style='width:200px;height:100px'>Existing target</button></body></html>",
    }));
    await page.goto("https://et-mask.test/", { waitUntil: "load" });
    // Dispatch exactly the document event the toolbar service worker injects.
    const pick = () => worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({
        target: { tabId: tabs[0].id, allFrames: true },
        func: () => document.dispatchEvent(new CustomEvent("et:toggle-pick")),
      });
    });
    const masks = page.locator("#element-transform-host .mask");
    const add = page.getByRole("button", { name: "添加矩形遮罩" });
    const edit = page.locator("#maskPanel");
    const field = (key) => edit.locator("[data-mask=" + key + "]");
    await pick();
    await add.click();
    assert.equal(await masks.count(), 1);
    assert.equal(await edit.isVisible(), true);
    for (const [key, value] of Object.entries({
      width: "280", height: "160", angle: "31.5", scaleX: "-1.2", scaleY: "0.8",
      skewX: "11", skewY: "-7", opacity: "0.5", color: "#d95823",
    })) {
      await field(key).fill(value);
      await field(key).blur();
    }
    const mask = masks.first();
    const css = await mask.evaluate((el) => ({
      transform: el.style.transform,
      color: getComputedStyle(el).backgroundColor,
      width: el.style.width,
      height: el.style.height,
      x: parseFloat(el.style.left),
      y: parseFloat(el.style.top),
    }));
    assert.equal(css.transform, "rotate(31.5deg) skewX(11deg) scale(-1.2, 0.8) skewY(-7deg)");
    assert.equal(css.color, "rgba(217, 88, 35, 0.5)");
    assert.equal(css.width, "280px");
    assert.equal(css.height, "160px");
    const rect = await mask.boundingBox();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 90, y - 70, { steps: 4 });
    await page.mouse.up();
    const moved = await mask.evaluate((el) => [parseFloat(el.style.left), parseFloat(el.style.top)]);
    assert.deepEqual(moved, [css.x - 90, css.y - 70]);
    await page.getByRole("button", { name: "收起" }).click();
    assert.equal(await edit.isVisible(), false);
    await mask.click();
    assert.equal(await field("color").inputValue(), "#d95823");
    const center = async (corner) => {
      const box = await mask.locator(`[data-corner="${corner}"]`).boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const [anchorX, anchorY] = await center("sw");
    const [handleX, handleY] = await center("ne");
    const [dx, dy] = await mask.evaluate((el) => {
      const delta = new DOMMatrixReadOnly(getComputedStyle(el).transform)
        .transformPoint(new DOMPoint(22, -16));
      return [delta.x, delta.y];
    });
    await page.mouse.move(handleX, handleY);
    await page.mouse.down();
    await page.mouse.move(handleX + dx, handleY + dy, { steps: 4 });
    await page.mouse.up();
    assert.equal(await field("width").inputValue(), "302");
    assert.equal(await field("height").inputValue(), "176");
    const [newAnchorX, newAnchorY] = await center("sw");
    assert.ok(Math.abs(anchorX - newAnchorX) < 1.5);
    assert.ok(Math.abs(anchorY - newAnchorY) < 1.5);
    await pick();
    await add.click();
    assert.equal(await masks.count(), 2);
    assert.equal(await field("angle").inputValue(), "0");
    await masks.last().dblclick();
    assert.equal(await masks.count(), 1);
    await masks.first().dblclick();
    assert.equal(await masks.count(), 0);
    assert.equal(await edit.isVisible(), false);
    await pick();
    const target = page.locator("#target");
    await target.click();
    await page.getByRole("button", { name: "+15°", exact: true }).click();
    assert.match(await target.evaluate((el) => el.style.transform), /^rotate\(15deg\)/);
    await page.getByRole("button", { name: "重置变换" }).click();
    assert.equal(await target.evaluate((el) => el.style.transform), "");
  } finally {
    await context?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
