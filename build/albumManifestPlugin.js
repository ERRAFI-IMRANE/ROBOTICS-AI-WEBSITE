import { dirname, resolve } from "node:path";
import { ALBUM_IMAGE_PATTERN, generateAlbumManifest } from "../scripts/generateAlbumManifest.js";

export function albumManifestPlugin() {
  let options;
  return {
    name: "club-album-manifest",
    configResolved(config) {
      options = { directory: resolve(config.publicDir, "album"), output: resolve(config.root, "src/data/albumFiles.generated.js") };
      generateAlbumManifest(options);
    },
    configureServer(server) {
      server.watcher.add(options.directory);
      const update = (file) => {
        if (resolve(dirname(file)) !== options.directory || !ALBUM_IMAGE_PATTERN.test(file)) return;
        if (generateAlbumManifest(options).changed) server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", update);
      server.watcher.on("unlink", update);
      server.httpServer?.once("close", () => {
        server.watcher.off("add", update);
        server.watcher.off("unlink", update);
      });
    },
  };
}
