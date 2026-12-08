// Writes the summary of a run, from the JSON report of Playwright, to the file of GITHUB_STEP_SUMMARY (or to the console).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AREAS } from "../src/coverage.ts";
import { enCastellano } from "../src/titulos.ts";

const REPORT = process.env.E2E_REPORT ?? "test-results/results.json";
const MAX = 900_000; // GitHub refuses a summary over 1 MiB

const noColor = (text = "") => text.replace(/\u001b\[[0-9;]*m/g, "");
const relative = (file) => path.relative(process.cwd(), file).split(path.sep).join("/");
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
// a fence longer than any inside the text, so that a message cannot break out of its block
const block = (text) => {
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
  return `${fence}text\n${text}\n${fence}`;
};

function* testsOf(suite, titles = []) {
  const here = suite.title && suite.title !== suite.file ? [...titles, suite.title] : titles;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) yield { spec, test, title: [...here, spec.title].join(" › ") };
  }
  for (const child of suite.suites ?? []) yield* testsOf(child, here);
}

/** The deepest step that carries the error. */
function failedStep(steps = []) {
  for (const step of steps) {
    if (step.error) return failedStep(step.steps) ?? step;
  }
  return undefined;
}

function diagnosis({ spec, test, title }) {
  const result = [...test.results].reverse().find((candidate) => candidate.status !== "passed" && candidate.status !== "skipped") ?? test.results.at(-1);
  const file = `tests/${spec.file}`;
  const lines = [`### ${ICON[test.status]} ${title}`, "", `- Test: \`${file}:${spec.line}:${spec.column}\` (project \`${test.projectName}\`, attempt ${result.retry + 1})`];
  const at = result.errorLocation;
  if (at) lines.push(`- Failed at: \`${relative(at.file)}:${at.line}:${at.column}\``);
  const step = failedStep(result.steps);
  if (step) lines.push(`- Step: **${step.title}** (${seconds(step.duration)})`);
  lines.push(`- Reproduce: \`npx playwright test ${file}:${spec.line}\``, "");
  const errors = (result.errors?.length ? result.errors : [result.error]).filter(Boolean);
  lines.push(block(errors.map((error) => noColor([error.message, error.stack].filter((part, i) => part && (i === 0 || !part.includes(error.message))).join("\n"))).join("\n\n") || `status: ${result.status}`));
  const attached = result.attachments.find((attachment) => attachment.name === "diagnostics" && attachment.body);
  if (attached) {
    const seen = JSON.parse(Buffer.from(attached.body, "base64").toString("utf8"));
    lines.push("", `**Last URL:** \`${seen.lastUrl || "-"}\``);
    for (const [label, values] of [["Failed responses (4xx/5xx)", seen.failedResponses], ["Console errors", seen.consoleErrors], ["Page errors", seen.pageErrors]]) {
      if (values.length) lines.push("", `**${label}:**`, block(values.slice(-30).join("\n")));
    }
  }
  const files = result.attachments.filter((attachment) => attachment.path).map((attachment) => `- ${attachment.name}: \`${relative(attachment.path)}\``);
  if (files.length) lines.push("", "**Files in the artifact:**", ...files);
  return lines.join("\n");
}

const ICON = { expected: "✅", unexpected: "❌", flaky: "⚠️", skipped: "⏭️" };
const WORDS = { expected: "pasa", unexpected: "falla", flaky: "pasa al reintentar", skipped: "saltada" };
/** The title as a sentence: without the tags that select it. */
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const plain = (title) => capitalize(enCastellano(title.replace(/\s+@\w+/g, "").trim()));

/** One group of tests (a `describe`): short ones in a list, long ones (a matrix) folded. */
function group(name, entries) {
  const failed = entries.filter(({ test }) => test.status === "unexpected").length;
  const items = entries.map(({ spec, test }) => `- ${ICON[test.status]} ${plain(spec.title)} (${seconds(test.results.at(-1)?.duration ?? 0)})`);
  return [`<details${failed ? " open" : ""}><summary><b>${plain(name)}</b>: ${entries.length - failed} de ${entries.length} ${failed ? "❌" : "✅"}</summary>`, "", ...items, "", "</details>", ""];
}

/** What is tested, by area, with the result of each test, and what is not tested yet. */
function coverage(tests) {
  const checks = tests.filter(({ test }) => test.projectName !== "setup");
  const setup = tests.filter(({ test }) => test.projectName === "setup");
  const known = new Set(AREAS.flatMap((area) => area.files));
  const areas = [...AREAS, { name: "Sin clasificar", about: "Pruebas que ningún área de src/coverage.ts incluye todavía.", files: [...new Set(checks.map(({ spec }) => spec.file))].filter((file) => !known.has(file)), pending: [] }]
    .filter((area) => area.files.length || area.pending.length);
  const of = (area) => checks.filter(({ spec }) => area.files.includes(spec.file));
  const count = (entries, status) => entries.filter(({ test }) => test.status === status).length;

  const lines = ["## Qué se prueba", "", "| Área | Pruebas | ✅ | ❌ | ⚠️ | ⏭️ | |", "| :--- | ---: | ---: | ---: | ---: | ---: | :--- |"];
  for (const area of areas) {
    const own = of(area);
    const state = !own.length ? "sin pruebas" : count(own, "unexpected") ? "falla" : "ok";
    lines.push(`| ${capitalize(area.name)} | ${own.length} | ${count(own, "expected")} | ${count(own, "unexpected")} | ${count(own, "flaky")} | ${count(own, "skipped")} | ${state} |`);
  }
  lines.push("", `Preparación (se crean las cuentas de prueba y se inicia sesión): ${setup.length ? `${count(setup, "expected")} de ${setup.length} ${count(setup, "expected") === setup.length ? "✅" : "❌"}` : "no se ejecutó"}.`, "");

  for (const area of areas) {
    const own = of(area);
    lines.push(`### ${own.length ? (count(own, "unexpected") ? "❌" : "✅") : "⬜"} ${capitalize(area.name)}`, "", capitalize(area.about), "");
    const groups = new Map();
    for (const entry of own) {
      const name = entry.title.split(" › ").slice(0, -1).join(" › ") || entry.spec.file;
      groups.set(name, [...(groups.get(name) ?? []), entry]);
    }
    for (const [name, entries] of groups) lines.push(...group(name, entries));
    if (area.pending.length) lines.push("**Todavía sin probar:**", "", ...area.pending.map((item) => `- ⬜ ${capitalize(item)}`), "");
  }
  return lines;
}

function summary() {
  const meta = [
    `| Dominio base | \`https://*.e2e.test\` (entorno desechable) |`,
    `| Lanzado por | ${process.env.E2E_SOURCE_REPO || "manual"} |`,
    `| Conjunto | ${process.env.E2E_SUITE || "all"} |`,
    `| Evento | ${process.env.GITHUB_EVENT_NAME ?? "local"} |`,
    `| Commit de kladiia-e2e | \`${process.env.GITHUB_SHA ?? "-"}\` |`,
    `| Imágenes | ${process.env.E2E_IMAGES || "-"} |`,
  ];
  if (!existsSync(REPORT)) {
    return ["## ❌ E2E no se ejecutó", "", "| | |", "| :--- | :--- |", ...meta, "", "No hay informe: el entorno falló antes de las pruebas. Mira el log del paso que falló."].join("\n");
  }
  const report = JSON.parse(readFileSync(REPORT, "utf8"));
  const tests = report.suites.flatMap((suite) => [...testsOf(suite)]);
  const failed = tests.filter(({ test }) => test.status === "unexpected");
  const { expected = 0, unexpected = 0, flaky = 0, skipped = 0, duration = 0 } = report.stats;
  const broken = unexpected > 0 || (report.errors?.length ?? 0) > 0 || tests.length === 0;
  const lines = [`## ${broken ? "❌ E2E ha fallado" : "✅ E2E correcto"}`, "", "| | |", "| :--- | :--- |", ...meta, "",
    "| Correctas | Fallidas | Inestables | Saltadas | Duración |", "| ---: | ---: | ---: | ---: | ---: |", `| ${expected} | ${unexpected} | ${flaky} | ${skipped} | ${seconds(duration)} |`, ""];
  if (report.errors?.length) lines.push("### Errors outside the tests", block(report.errors.map((error) => noColor(error.message)).join("\n\n")), "");
  if (!tests.length) lines.push("No se ejecutó ninguna prueba: revisa el filtro del conjunto.");
  lines.push(...coverage(tests));
  if (failed.length) {
    lines.push("## Diagnosis (copy and paste into Claude)", "", "Kladiia end-to-end tests failed. Find the cause of each failure.", "", ...failed.map((one) => `${diagnosis(one)}\n`));
  }
  // a test that passed on a retry says why its earlier attempt failed; after the failures, which come first if the summary is cut
  const unstable = tests.filter(({ test }) => test.status === "flaky");
  if (unstable.length) {
    lines.push("## Unstable tests (passed on a retry)", "", "Why the failed attempt of each one failed.", "", ...unstable.map((one) => `${diagnosis(one)}\n`));
  }
  return lines.join("\n");
}

let text = summary();
if (text.length > MAX) text = `${text.slice(0, MAX)}\n\n(cut: see the artifact)`;
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
else console.log(text);
