import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { generateAlbumManifest, readAlbumFiles } from "./generateAlbumManifest.js";
import { albumManifestPlugin } from "../build/albumManifestPlugin.js";
import { ALBUM_PHOTOS, pickRandomAlbumPhotos } from "../src/data/albumPhotos.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "rai-album-test-"));
  const directory = join(root, "public", "album");
  mkdirSync(directory, { recursive: true });
  t.after(() => {
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep) || !root.includes("rai-album-test-")) throw new Error("Invalid test cleanup path");
    rmSync(root, { recursive: true, force: true });
  });
  return { root, directory, output: join(root, "src/data/albumFiles.generated.js") };
}

test("album discovery preserves file case, sorts numerically and ignores non-images/directories", (t) => {
  const options = fixture(t);
  for (const name of ["10.jpg", "2.JPG", "3.JPEG", "4.png", "5.webp", "6.AVIF", "7.gif", "notes.txt", "photo.png.backup"]) {
    writeFileSync(join(options.directory, name), "fixture");
  }
  mkdirSync(join(options.directory, "not-a-file.jpg"));
  assert.deepEqual(readAlbumFiles(options.directory), ["2.JPG", "3.JPEG", "4.png", "5.webp", "6.AVIF", "7.gif", "10.jpg"]);
});

test("generation includes additions and removals automatically without editing source", async (t) => {
  const options = fixture(t);
  writeFileSync(join(options.directory, "1.jpg"), "fixture");
  assert.equal(generateAlbumManifest(options).changed, true);
  assert.equal(generateAlbumManifest(options).changed, false);
  writeFileSync(join(options.directory, "New club photo #2.PNG"), "fixture");
  const updated = generateAlbumManifest(options);
  assert.equal(updated.changed, true);
  assert.deepEqual(updated.files, ["1.jpg", "New club photo #2.PNG"]);
  const module = await import(pathToFileURL(options.output).href);
  assert.deepEqual(module.default, updated.files);
  assert.ok(Object.isFrozen(module.default));
  unlinkSync(join(options.directory, "1.jpg"));
  assert.deepEqual(generateAlbumManifest(options).files, ["New club photo #2.PNG"]);
});

test("Vite itself refreshes the manifest before builds, without relying on an npm hook", (t) => {
  const options = fixture(t);
  const config = { root: options.root, publicDir: join(options.root, "public") };
  writeFileSync(join(options.directory, "25.png"), "fixture");
  albumManifestPlugin().configResolved(config);
  assert.match(readFileSync(options.output, "utf8"), /25\.png/);
  writeFileSync(join(options.directory, "28.png"), "fixture");
  albumManifestPlugin().configResolved(config);
  assert.match(readFileSync(options.output, "utf8"), /28\.png/);
});

test("development watches album additions/removals and unregisters its listeners", (t) => {
  const options = fixture(t);
  const plugin = albumManifestPlugin();
  plugin.configResolved({ root: options.root, publicDir: join(options.root, "public") });
  const watcher = new EventEmitter();
  watcher.add = (directory) => assert.equal(directory, options.directory);
  const httpServer = new EventEmitter();
  const reloads = [];
  plugin.configureServer({ watcher, httpServer, ws: { send: (message) => reloads.push(message) } });
  const newPhoto = join(options.directory, "29.webp");
  writeFileSync(newPhoto, "fixture");
  watcher.emit("add", newPhoto);
  assert.match(readFileSync(options.output, "utf8"), /29\.webp/);
  assert.deepEqual(reloads, [{ type: "full-reload" }]);
  watcher.emit("add", join(options.root, "other.jpg"));
  assert.equal(reloads.length, 1);
  unlinkSync(newPhoto);
  watcher.emit("unlink", newPhoto);
  assert.doesNotMatch(readFileSync(options.output, "utf8"), /29\.webp/);
  httpServer.emit("close");
  assert.equal(watcher.listenerCount("add"), 0);
  assert.equal(watcher.listenerCount("unlink"), 0);
});

test("missing or empty album produces a valid empty manifest", (t) => {
  const options = fixture(t);
  assert.deepEqual(generateAlbumManifest(options).files, []);
  assert.deepEqual(readAlbumFiles(join(options.root, "missing")), []);
});

test("every discovered photo powers the same shared album and random seven-photo selection", () => {
  assert.deepEqual(ALBUM_PHOTOS.map((photo) => decodeURIComponent(photo.src.slice("/album/".length))), readAlbumFiles());
  const snapshot = [...ALBUM_PHOTOS];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const selected = pickRandomAlbumPhotos(7);
    assert.equal(selected.length, Math.min(7, ALBUM_PHOTOS.length));
    assert.equal(new Set(selected.map((photo) => photo.src)).size, selected.length);
  }
  assert.equal(pickRandomAlbumPhotos(-1).length, 0);
  assert.equal(pickRandomAlbumPhotos(10000).length, ALBUM_PHOTOS.length);
  assert.deepEqual(ALBUM_PHOTOS, snapshot);
  const gallery = readFileSync(new URL("../src/components/FullNavMenu/navigationGallery.js", import.meta.url), "utf8");
  assert.match(gallery, /ALBUM_PHOTOS\.map/);
  const preload = readFileSync(new URL("../src/lib/publicWorkspace.js", import.meta.url), "utf8");
  assert.match(preload, /ALBUM_PHOTOS\.map/);
});
