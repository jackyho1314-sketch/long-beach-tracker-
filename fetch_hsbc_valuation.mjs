#!/usr/local/bin/node
/**
 * 透過本機 Google Chrome（Chrome DevTools Protocol）實時查詢
 * HSBC 滙豐香港網上物業估價：浪澄灣 6座 20D、8座 20A、9座 20B。
 * 嚴格遵守 AGENTS.md：只查詢 HSBC、絕不繞過任何驗證碼、查無資料如實回報。
 */
import { spawn } from "node:child_process";

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HSBC_URL = "https://www.hsbc.com.hk/zh-hk/mortgages/tools/property-valuation/";
const DEBUG_PORT = 9229;

const TARGET_UNITS = [
  { label: "6座 20D", blockPatterns: ["第6座", "6座", "Block 6", "Tower 6", "6"], floorPatterns: ["20樓", "20/F", "20"], flatPatterns: ["D室", "Flat D", "D"] },
  { label: "8座 20A", blockPatterns: ["第8座", "8座", "Block 8", "Tower 8", "8"], floorPatterns: ["20樓", "20/F", "20"], flatPatterns: ["A室", "Flat A", "A"] },
  { label: "9座 20B", blockPatterns: ["第9座", "9座", "Block 9", "Tower 9", "9"], floorPatterns: ["20樓", "20/F", "20"], flatPatterns: ["B室", "Flat B", "B"] }
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJS(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error("JS exception: " + JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function waitForCDP(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (resp.ok) {
        const targets = await resp.json();
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error("Chrome DevTools Protocol 啟動逾時");
}

async function waitForOptions(cdp, selectId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const opts = await cdp.evalJS(`(() => {
      const el = document.getElementById(${JSON.stringify(selectId)});
      if (!el || !el.selectize) return null;
      const entries = Object.values(el.selectize.options || {}).map(o => ({
        value: String(o.value ?? ""),
        text: String(o.text ?? "")
      })).filter(o => o.value !== "" && o.value !== "選擇" && o.text !== "選擇" && o.text.toLowerCase() !== "select");
      return entries.length > 0 ? entries : null;
    })()`);
    if (opts && opts.length > 0) return opts;
    await sleep(300);
  }
  return [];
}

function pickOption(options, patterns, exactPreferred = false) {
  for (const pat of patterns) {
    const pLower = pat.toLowerCase();
    const exact = options.find((o) => o.text.trim().toLowerCase() === pLower || o.value.trim().toLowerCase() === pLower);
    if (exact) return exact;
  }
  if (!exactPreferred) {
    for (const pat of patterns) {
      const pLower = pat.toLowerCase();
      const partial = options.find((o) => o.text.toLowerCase().includes(pLower));
      if (partial) return partial;
    }
  }
  // Numeric fallback for floor/block (e.g. "20" matches "20" or "20/F" or "20樓" without matching "200")
  for (const pat of patterns) {
    const rx = new RegExp(`(^|[^0-9A-Za-z])${pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9A-Za-z]|$)`, "i");
    const m = options.find((o) => rx.test(o.text.trim()));
    if (m) return m;
  }
  return null;
}

async function selectValue(cdp, selectId, value) {
  await cdp.evalJS(`(() => {
    const el = document.getElementById(${JSON.stringify(selectId)});
    if (!el || !el.selectize) throw new Error("Missing selectize: " + ${JSON.stringify(selectId)});
    el.selectize.setValue(${JSON.stringify(value)}, false);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}

async function main() {
  const chrome = spawn(CHROME_PATH, [
    "--headless=new",
    "--disable-gpu",
    `--remote-debugging-port=${DEBUG_PORT}`,
    "--user-data-dir=/tmp/chrome-hsbc-cdp",
    "--window-size=1280,900",
    "about:blank"
  ], { stdio: "ignore" });

  let cdp = null;
  try {
    const target = await waitForCDP(DEBUG_PORT);
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.navigate", { url: HSBC_URL });

    // Wait for zone selectize to populate
    const zones = await waitForOptions(cdp, "tools_form_1", 20000);
    if (zones.length === 0) {
      const bodySnippet = await cdp.evalJS(`document.body?.innerText?.slice(0, 600) || ""`);
      console.log(JSON.stringify({ ok: false, error: "區域選項未載入", bodySnippet }, null, 2));
      return;
    }

    const kowloon = pickOption(zones, ["九龍", "Kowloon"]);
    if (!kowloon) {
      console.log(JSON.stringify({ ok: false, error: "找不到九龍選項", zones }, null, 2));
      return;
    }
    await selectValue(cdp, "tools_form_1", kowloon.value);

    const districts = await waitForOptions(cdp, "tools_form_2", 15000);
    const tkt = pickOption(districts, ["大角咀", "奧運", "Tai Kok Tsui", "Olympic"]);
    if (!tkt) {
      console.log(JSON.stringify({ ok: false, error: "找不到大角咀/奧運選項", districts }, null, 2));
      return;
    }
    await selectValue(cdp, "tools_form_2", tkt.value);

    const estates = await waitForOptions(cdp, "tools_form_3", 15000);
    const longBeach = pickOption(estates, ["浪澄灣", "THE LONG BEACH", "LONG BEACH"]);
    if (!longBeach) {
      console.log(JSON.stringify({ ok: false, error: "找不到浪澄灣選項", sampleEstates: estates.slice(0, 30) }, null, 2));
      return;
    }
    await selectValue(cdp, "tools_form_3", longBeach.value);

    const blocks = await waitForOptions(cdp, "tools_form_4", 15000);
    const results = [];

    for (const unit of TARGET_UNITS) {
      const blk = pickOption(blocks, unit.blockPatterns);
      if (!blk) {
        results.push({ unit: unit.label, status: "查無資料", reason: "找不到座數", availableBlocks: blocks.map((b) => b.text) });
        continue;
      }

      // Reset block -> floor -> flat cleanly
      await selectValue(cdp, "tools_form_4", blk.value);
      await sleep(400);
      const floors = await waitForOptions(cdp, "tools_form_5", 15000);
      const flr = pickOption(floors, unit.floorPatterns, true);
      if (!flr) {
        results.push({ unit: unit.label, status: "查無資料", reason: "找不到層數", availableFloors: floors.slice(0, 30).map((f) => f.text) });
        continue;
      }

      await selectValue(cdp, "tools_form_5", flr.value);
      await sleep(400);
      const flats = await waitForOptions(cdp, "tools_form_6", 15000);
      const flt = pickOption(flats, unit.flatPatterns, true);
      if (!flt) {
        results.push({ unit: unit.label, status: "查無資料", reason: "找不到室號", availableFlats: flats.map((f) => f.text) });
        continue;
      }

      // Record previous valuation address so we wait for fresh update
      const prevAddr = await cdp.evalJS(`document.querySelector('[data-name="address"]')?.textContent?.trim() || ""`);

      await selectValue(cdp, "tools_form_6", flt.value);
      await sleep(500);

      // Click submit button
      await cdp.evalJS(`(() => {
        const btn = document.querySelector("a.search-button");
        if (btn) btn.click();
      })()`);

      // Wait for result to populate/update
      let data = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 15000) {
        const snap = await cdp.evalJS(`(() => {
          const get = (n) => document.querySelector('[data-name="' + n + '"]')?.textContent?.trim() || "";
          const errEl = document.querySelector('[data-for="propertyValuationToolSystemError"] .message-content');
          const errVisible = errEl && !errEl.closest('.hide');
          return {
            address: get("address"),
            valuation: get("valuation"),
            grossFloorArea: get("grossFloorArea"),
            saleableArea: get("saleableArea"),
            propertyAge: get("propertyAge"),
            valuationDate: get("valuationDate"),
            errorText: errVisible ? errEl.textContent.trim() : ""
          };
        })()`);
        if (snap.errorText) {
          data = snap;
          break;
        }
        if (snap.valuation && snap.address && snap.address !== prevAddr) {
          data = snap;
          break;
        }
        await sleep(350);
      }

      results.push({
        unit: unit.label,
        selected: { zone: kowloon.text, district: tkt.text, estate: longBeach.text, block: blk.text, floor: flr.text, flat: flt.text },
        url: HSBC_URL,
        result: data || { status: "查無資料", reason: "等待估價結果逾時" }
      });
    }

    console.log(JSON.stringify({ ok: true, fetchedAt: new Date().toISOString(), results }, null, 2));
  } finally {
    if (cdp) cdp.close();
    try { chrome.kill("SIGTERM"); } catch {}
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }));
  process.exit(1);
});
