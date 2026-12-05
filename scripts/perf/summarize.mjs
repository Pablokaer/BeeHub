// Prints the JSON written by measure-http.ts and measure-services.ts (--json=…) as Markdown tables,
// for the nightly job summary. Report only: there are no budgets yet, so it never fails on numbers.
// Usage: node scripts/perf/summarize.mjs [--http=http.json] [--services=services.json]
import fs from "node:fs";

const args = new Map(process.argv.slice(2).map((a) => { const [k = "", v] = a.replace(/^--/, "").split("="); return [k, v]; }));
const read = (file) => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
const md = [];

const http = read(args.get("http"));
if (http) {
  md.push(`### HTTP (viewer ${http.viewer}, ${http.runs} runs, concurrency ${http.concurrency})\n`);
  md.push("| Page | HTTP | TTFB p50 ms | Total p50 ms | Total p95 ms | Max ms |\n|---|---|---|---|---|---|");
  for (const r of http.results) md.push(`| ${r.name} | ${r.status} | ${r.ttfbP50} | ${r.totalP50} | ${r.totalP95} | ${r.totalMax} |`);
} else md.push("### HTTP\n\nNo results (the step failed before writing them).");

const services = read(args.get("services"));
if (services) {
  md.push(`\n### Services (${services.runs} runs)\n`);
  md.push("| Path | Viewer | p50 ms | p95 ms | Max ms | Note |\n|---|---|---|---|---|---|");
  for (const r of services.results) md.push(`| ${r.path} | ${r.viewer} | ${r.p50} | ${r.p95} | ${r.max} | ${r.note ?? ""} |`);
} else md.push("\n### Services\n\nNo results (the step failed before writing them).");

console.log(md.join("\n"));
