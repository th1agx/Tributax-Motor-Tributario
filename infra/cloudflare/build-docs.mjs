// O Worker não tem disco: a documentação pública vai embutida no pacote.
// Roda automaticamente antes de "wrangler dev/deploy" (ver wrangler.jsonc).
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(here, "../../docs");
const target = path.join(here, "generated", "docs.ts");

const PUBLISHED = new Set([".md", ".yaml", ".html", ".css", ".js", ".svg"]);
/** Documentos internos nunca são publicados (mesma regra do .dockerignore). */
const INTERNAL = /(^|\/)auditoria-/;

const files = {};
async function walk(prefix) {
  const entries = await readdir(path.join(docsDir, prefix), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walk(rel);
    else if (PUBLISHED.has(path.extname(entry.name)) && !INTERNAL.test(rel)) {
      files[rel] = (await readFile(path.join(docsDir, rel), "utf-8")).replaceAll("\r\n", "\n");
    }
  }
}
await walk("");

await mkdir(path.dirname(target), { recursive: true });
await writeFile(
  target,
  `// Gerado por build-docs.mjs — não edite.\nexport const DOCS: Readonly<Record<string, string>> = ${JSON.stringify(files, null, 1)};\n`,
);
console.log(`documentação embutida: ${Object.keys(files).length} arquivos`);
