import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = new URL("../", import.meta.url);
const markdown = await readFile(new URL("USER_GUIDE.md", root), "utf8");
const escape = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const inline = (value) => escape(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const asset = async (path, type) =>
  `data:${type};base64,${(await readFile(new URL(path, root))).toString("base64")}`;

const blocks = [];
let list = "";
for (const rawLine of markdown.split(/\r?\n/)) {
  const line = rawLine.trim();
  const item = /^(\d+\. |- )(.*)$/.exec(line);
  const listType = item ? (item[1] === "- " ? "ul" : "ol") : "";
  if (list !== listType) {
    if (list) blocks.push(`</${list}>`);
    if (listType) blocks.push(`<${listType}>`);
    list = listType;
  }
  if (item) {
    blocks.push(`<li>${inline(item[2])}</li>`);
    continue;
  }
  const heading = /^(#{1,3}) (.*)$/.exec(line);
  const image = /^!\[([^\]]+)\]\((docs\/guide\/[a-z]+\.png)\)$/.exec(line);
  if (heading) blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
  else if (image) blocks.push(`<figure><img src="${await asset(image[2], "image/png")}" alt="${escape(image[1])}"><figcaption>${escape(image[1])}</figcaption></figure>`);
  else if (line) blocks.push(`<p>${inline(line)}</p>`);
}
if (list) blocks.push(`</${list}>`);

const logo = await asset("public/BantayDose-Logo.svg", "image/svg+xml");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 1130 } });
  await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>BantayDose user guide</title>
  <style>
    @page { size: A4; margin: 14mm 15mm 17mm; }
    body { font: 10.8pt/1.45 Arial, sans-serif; color: #103d35; margin: 0; }
    .brand { display: block; width: 44mm; margin-bottom: 7mm; }
    h1 { font-size: 28pt; margin: 0 0 2mm; line-height: 1.14; }
    h2 { font-size: 21pt; margin: 0 0 5mm; padding-bottom: 2mm; border-bottom: 2px solid #86ebc4; line-height: 1.18; break-after: avoid; }
    h2:not(:first-of-type) { break-before: page; }
    h2:first-of-type { margin-top: 8mm; }
    h3 { font-size: 13pt; margin: 5mm 0 2mm; break-after: avoid; }
    p, ol, ul { margin: 0 0 3.5mm; }
    ol, ul { padding-left: 5.5mm; }
    li { margin-bottom: 2.5mm; break-inside: avoid; }
    li::marker { color: #08765d; font-weight: bold; }
    figure { float: right; width: 57mm; margin: 0 0 4mm 6mm; break-inside: avoid; }
    figure img { box-sizing: border-box; display: block; width: 100%; border: 1px solid #b9d4c8; border-radius: 3mm; }
    figcaption { color: #50655e; font-size: 8.5pt; margin-top: 1.5mm; }
  </style></head><body><img class="brand" src="${logo}" alt="BantayDose">${blocks.join("\n")}</body></html>`);
  await page.evaluate(() => Promise.all(Array.from(document.images, (image) => image.decode())));
  await page.pdf({
    path: fileURLToPath(new URL("public/BantayDose-Caregiver-Guide.pdf", root)),
    preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: '<div style="font:9pt Arial;color:#50655e;margin:0 15mm;width:100%;display:flex;justify-content:space-between"><span>BantayDose · User guide</span><span class="pageNumber"></span></div>',
    tagged: true, outline: true,
  });
} finally {
  await browser.close();
}
