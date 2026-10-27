import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ALBUM_IMAGE_PATTERN = /\.(?:jpe?g|png|webp|avif|gif)$/i;
const projectRoot = fileURLToPath(new URL("../", import.meta.url));

export function readAlbumFiles(directory = resolve(projectRoot, "public/album")) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ALBUM_IMAGE_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function generateAlbumManifest({
  directory = resolve(projectRoot, "public/album"),
  output = resolve(projectRoot, "src/data/albumFiles.generated.js"),
} = {}) {
  const files = readAlbumFiles(directory);
  const source = `// Generated from public/album. Do not edit; Vite rebuilds this list automatically.\nexport default Object.freeze(${JSON.stringify(files, null, 2)});\n`;
  let previous = "";
  try { previous = readFileSync(output, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const changed = previous !== source;
  if (changed) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, source, "utf8");
  }
  return { files, changed };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { files } = generateAlbumManifest();
  process.stdout.write(`Album manifest: ${files.length} images.\n`);
}
