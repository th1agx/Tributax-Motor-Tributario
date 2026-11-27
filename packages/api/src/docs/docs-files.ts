import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Port — de onde vêm os arquivos de documentação. No processo Node é a pasta
 * docs/ do repositório; no Worker (sem disco) o conteúdo vai embutido no
 * pacote. Caminhos são relativos a docs/, com separador "/".
 */
export interface DocsFiles {
  /** Rejeita quando o arquivo não existe. */
  read(file: string): Promise<string>;
  list(): Promise<readonly string[]>;
}

export const DOCS_FILES = "DOCS_FILES";

export function diskDocs(): DocsFiles {
  // resolvido só no uso: fora do Node, import.meta.url pode não existir
  const root = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../docs");

  return {
    async read(file) {
      const dir = root();
      const target = path.join(dir, file);
      if (!target.startsWith(dir + path.sep)) throw new Error(`fora de docs/: ${file}`);
      return readFile(target, "utf-8");
    },
    async list() {
      const dir = root();
      const out: string[] = [];
      async function walk(prefix: string): Promise<void> {
        for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(rel);
          else out.push(rel);
        }
      }
      await walk("");
      return out.sort();
    },
  };
}
