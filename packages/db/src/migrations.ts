import { fileURLToPath } from 'node:url';

export type Dialect = 'sqlite' | 'postgres';

export function migrationsFolderFor(dialect: Dialect): string {
  return fileURLToPath(new URL(`../migrations/${dialect}`, import.meta.url));
}
