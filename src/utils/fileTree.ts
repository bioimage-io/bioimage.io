/**
 * Flattening the upload page's file tree into the plain path list the validator compares against.
 *
 * WHY THIS IS SEPARATE. The file-reference resolver that decides which referenced files a package
 * is missing lives in `referencedFiles.ts`. It understands the RDF 0.4 shapes
 * that pack `<file>:<callable>` and an import path into the same field, and it was checked over
 * all 185 published models. It takes a flat list of paths.
 *
 * The upload page does not hold a flat list. It holds a TREE, because a folder upload and a zip
 * both arrive with directories, so a file in a subdirectory is a child rather than a top-level
 * entry. Mapping only the top level would leave every nested file out of the list, and a
 * reference to one would then read as missing: the same false refusal of a complete package that
 * an earlier version made.
 */

/** The minimum a tree node needs. Mirrors the upload page's own FileNode. */
export interface FileTreeNode {
  path: string;
  isDirectory?: boolean;
  children?: FileTreeNode[] | null;
}

/** `./weights.pt` and `weights.pt` are the same entry in a package. */
function normalise(path: string): string {
  let text = path.trim();
  while (text.startsWith('./')) text = text.slice(2);
  return text;
}

/**
 * Every file path in a possibly nested tree, de-duplicated, directories excluded.
 *
 * A directory is not a file, so it never appears: a reference is to a file, and offering a
 * directory's own path as something that could satisfy one would make a missing file look present.
 */
export function flattenFilePaths(
  nodes: readonly FileTreeNode[] | null | undefined,
): string[] {
  const out: string[] = [];
  const walk = (list: readonly FileTreeNode[] | null | undefined) => {
    (list || []).forEach((node) => {
      if (!node) return;
      if (node.isDirectory) {
        walk(node.children);
        return;
      }
      if (typeof node.path === 'string' && node.path) out.push(normalise(node.path));
      // A non-directory carrying children is not a shape this page produces, but walking it costs
      // nothing and missing a file would cost a refusal.
      if (node.children && node.children.length) walk(node.children);
    });
  };
  walk(nodes);
  return Array.from(new Set(out));
}
